# Certificates the servers trust

`supabase-ca.crt`: Supabase's own certificate authority. With it here, every connection to Supabase
checks it's really Supabase at the other end. Without it a connection is encrypted but not checked,
and each server says so in its log as it starts.

To add it: Supabase, Project Settings, Database, SSL Configuration, Download certificate. Save it here as
`supabase-ca.crt`, then check it before shipping, with the host from `PRIMARY_URL`:

```
openssl s_client -starttls postgres -connect HOST:6543 -verify_hostname HOST -verify_return_error \
  -CAfile server/certs/supabase-ca.crt < /dev/null
```

It says `Verify return code: 0 (ok)`. Anything else, and the servers couldn't reach the database with it.
