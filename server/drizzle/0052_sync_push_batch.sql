-- Hot-path sync push (ADR 0007): validates the library session, locks the library row, and applies
-- a sorted batch of read.put, time.put, simple edit.put (without ai), and pre-rejected bad_change
-- items in one database round trip.
CREATE OR REPLACE FUNCTION sync_push_batch(
  p_library_id text,
  p_session_epoch integer,
  p_client_id text,
  p_mutations jsonb
)
RETURNS TABLE (
  authorized boolean,
  rev bigint,
  last_mutation_id bigint,
  rejected jsonb,
  timeline text
)
LANGUAGE plpgsql
AS $$
DECLARE
  v_now timestamptz := now();
  v_rev bigint;
  v_retired_at timestamptz;
  v_key_enabled boolean;
  v_key_epoch integer;
  v_last_active_at timestamptz;
  v_touch_active boolean;
  v_last_id bigint;
  v_next_rev bigint;
  v_fresh_count integer := 0;
  v_max_id bigint := 0;
  v_rejected jsonb := '[]'::jsonb;
  v_applied boolean;
  v_out_rev bigint;
  v_timeline text;
  v_item jsonb;
  v_id bigint;
  v_type text;
  v_read jsonb;
  v_edit jsonb;
  v_read_at timestamptz;
BEGIN
  SELECT l.rev, l.retired_at, l.key_enabled, l.key_epoch, l.last_active_at
    INTO v_rev, v_retired_at, v_key_enabled, v_key_epoch, v_last_active_at
    FROM libraries l
   WHERE l.id = p_library_id
     FOR UPDATE;

  IF NOT FOUND OR v_retired_at IS NOT NULL OR NOT v_key_enabled OR v_key_epoch <> p_session_epoch THEN
    RETURN QUERY SELECT false, 0::bigint, 0::bigint, '[]'::jsonb, NULL::text;
    RETURN;
  END IF;

  v_touch_active := (v_now - v_last_active_at) > interval '1 day';

  SELECT sc.last_mutation_id
    INTO v_last_id
    FROM sync_clients sc
   WHERE sc.library_id = p_library_id
     AND sc.client_id = p_client_id;

  IF NOT FOUND THEN
    INSERT INTO sync_clients (library_id, client_id)
    VALUES (p_library_id, p_client_id)
    ON CONFLICT (library_id, client_id) DO NOTHING;
    v_last_id := 0;
  END IF;

  v_next_rev := v_rev + 1;

  FOR v_item IN SELECT value FROM jsonb_array_elements(p_mutations) LOOP
    v_id := (v_item ->> 'id')::bigint;
    IF v_id <= v_last_id THEN
      CONTINUE;
    END IF;

    v_fresh_count := v_fresh_count + 1;
    v_max_id := v_id;
    v_type := v_item ->> 'type';

    IF v_type = 'reject' THEN
      v_rejected := v_rejected || jsonb_build_array(jsonb_build_object(
        'id', v_id,
        'code', v_item ->> 'code',
        'message', v_item ->> 'message'
      ));
      CONTINUE;
    END IF;

    BEGIN
      IF v_type = 'read.put' THEN
        v_read := v_item -> 'read';
        v_read_at := to_timestamp((v_item ->> 'readAtMs')::numeric / 1000.0);
        INSERT INTO reading_states (
          library_id, book_id, position, progress, line, words, words_read, mark, read_at, rev
        )
        VALUES (
          p_library_id,
          v_item ->> 'bookId',
          NULLIF(v_read -> 'pos', 'null'::jsonb),
          (v_read ->> 'progress')::double precision,
          v_read ->> 'line',
          (v_read ->> 'words')::integer,
          COALESCE((v_read ->> 'wordsRead')::integer, 0),
          NULLIF(v_read -> 'mark', 'null'::jsonb),
          v_read_at,
          v_next_rev
        )
        ON CONFLICT (library_id, book_id) DO UPDATE
        SET
          position = CASE
            WHEN reading_states.read_at <= EXCLUDED.read_at THEN EXCLUDED.position
            ELSE reading_states.position
          END,
          progress = CASE
            WHEN reading_states.read_at <= EXCLUDED.read_at THEN EXCLUDED.progress
            ELSE reading_states.progress
          END,
          line = CASE
            WHEN reading_states.read_at <= EXCLUDED.read_at THEN EXCLUDED.line
            ELSE reading_states.line
          END,
          words = CASE
            WHEN reading_states.read_at <= EXCLUDED.read_at THEN COALESCE(EXCLUDED.words, reading_states.words)
            ELSE reading_states.words
          END,
          read_at = CASE
            WHEN reading_states.read_at <= EXCLUDED.read_at THEN EXCLUDED.read_at
            ELSE reading_states.read_at
          END,
          words_read = CASE
            WHEN EXCLUDED.words_read > 0 AND reading_states.words_read < EXCLUDED.words_read THEN EXCLUDED.words_read
            ELSE reading_states.words_read
          END,
          mark = CASE
            WHEN EXCLUDED.mark IS NOT NULL AND (
              reading_states.mark IS NULL OR
              (COALESCE((reading_states.mark ->> 'n')::integer, 0), (reading_states.mark ->> 'progress')::double precision)
                < (COALESCE((EXCLUDED.mark ->> 'n')::integer, 0), (EXCLUDED.mark ->> 'progress')::double precision)
            ) THEN EXCLUDED.mark
            ELSE reading_states.mark
          END,
          rev = v_next_rev
        WHERE reading_states.read_at <= EXCLUDED.read_at
           OR (EXCLUDED.words_read > 0 AND reading_states.words_read < EXCLUDED.words_read)
           OR (
             EXCLUDED.mark IS NOT NULL AND (
               reading_states.mark IS NULL OR
               (COALESCE((reading_states.mark ->> 'n')::integer, 0), (reading_states.mark ->> 'progress')::double precision)
                 < (COALESCE((EXCLUDED.mark ->> 'n')::integer, 0), (EXCLUDED.mark ->> 'progress')::double precision)
             )
           );

      ELSIF v_type = 'time.put' THEN
        INSERT INTO reading_time (library_id, book_id, day, device, seconds, rev)
        VALUES (
          p_library_id,
          v_item ->> 'bookId',
          v_item ->> 'day',
          v_item ->> 'device',
          (v_item ->> 'seconds')::integer,
          v_next_rev
        )
        ON CONFLICT (library_id, book_id, day, device) DO UPDATE
        SET seconds = GREATEST(reading_time.seconds, EXCLUDED.seconds),
            rev = v_next_rev
        WHERE reading_time.seconds < EXCLUDED.seconds;

      ELSIF v_type = 'edit.put' THEN
        v_edit := v_item -> 'edit';
        UPDATE library_items
           SET edit_title = CASE WHEN v_edit ? 'title' THEN v_edit ->> 'title' ELSE edit_title END,
               edit_color = CASE WHEN v_edit ? 'color' THEN v_edit ->> 'color' ELSE edit_color END,
               favorite = CASE WHEN v_edit ? 'favorite' THEN (v_edit ->> 'favorite')::boolean ELSE favorite END,
               edit_series = CASE WHEN v_edit ? 'series' THEN v_edit ->> 'series' ELSE edit_series END,
               edit_series_index = CASE WHEN v_edit ? 'seriesIndex' THEN (v_edit ->> 'seriesIndex')::double precision ELSE edit_series_index END,
               edit_genre = CASE WHEN v_edit ? 'genre' THEN v_edit ->> 'genre' ELSE edit_genre END,
               edit_adult = CASE WHEN v_edit ? 'adult' THEN (v_edit ->> 'adult')::boolean ELSE edit_adult END,
               edit_status = CASE WHEN v_edit ? 'status' THEN v_edit ->> 'status' ELSE edit_status END,
               edit_track = CASE WHEN v_edit ? 'track' THEN (v_edit ->> 'track')::boolean ELSE edit_track END,
               rev = v_next_rev
         WHERE library_id = p_library_id
           AND book_id = v_item ->> 'bookId';

        IF NOT FOUND THEN
          v_rejected := v_rejected || jsonb_build_array(jsonb_build_object(
            'id', v_id,
            'code', 'not_found',
            'message', 'That book isn’t in this library.'
          ));
        END IF;
      END IF;
    EXCEPTION
      WHEN data_exception OR integrity_constraint_violation THEN
        v_rejected := v_rejected || jsonb_build_array(jsonb_build_object(
          'id', v_id,
          'code', 'rejected',
          'message', 'The server couldn’t save this change.'
        ));
    END;
  END LOOP;

  IF v_fresh_count = 0 THEN
    IF v_touch_active THEN
      UPDATE libraries SET last_active_at = v_now WHERE id = p_library_id;
    END IF;
    SELECT m.timeline INTO v_timeline FROM sync_meta m WHERE m.id = 1;
    RETURN QUERY SELECT true, v_rev, v_last_id, '[]'::jsonb, v_timeline;
    RETURN;
  END IF;

  v_applied := v_fresh_count > jsonb_array_length(v_rejected);
  IF v_applied THEN
    v_out_rev := v_next_rev;
    IF v_touch_active THEN
      UPDATE libraries SET rev = v_next_rev, last_active_at = v_now WHERE id = p_library_id;
    ELSE
      UPDATE libraries SET rev = v_next_rev WHERE id = p_library_id;
    END IF;
  ELSE
    v_out_rev := v_rev;
    IF v_touch_active THEN
      UPDATE libraries SET last_active_at = v_now WHERE id = p_library_id;
    END IF;
  END IF;

  UPDATE sync_clients
     SET last_mutation_id = v_max_id,
         last_seen_at = v_now
   WHERE library_id = p_library_id
     AND client_id = p_client_id;

  SELECT m.timeline INTO v_timeline FROM sync_meta m WHERE m.id = 1;
  RETURN QUERY SELECT true, v_out_rev, v_max_id, v_rejected, v_timeline;
END;
$$;
