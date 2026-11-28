/*
 * The voices built into the app, Phonon's (ADR 0005, ADR 0006; voice-files.json has their files).
 * Each speaks one language, the language of its model: English on Phonon 31M, French, German,
 * Spanish and Portuguese each on its own Phonon 40m. A book reads in its own language's voices.
 * The app lists the readers in this order (frontend voice/catalog.ts). The characters (English
 * only) aren't listed: the AI marker gives them to people they suit (ai/tools/casting.ts). `about`
 * is for the marker: how the voice sounds (from gradium/phonon-voices' own words) and who it suits.
 */

export type VoiceModel = 'phonon';
export const VOICE_MODELS: VoiceModel[] = ['phonon'];

/** The languages read aloud, by their ISO 639-1 code. */
export type Lang = 'en' | 'fr' | 'de' | 'es' | 'pt';
export const LANGS: Lang[] = ['en', 'fr', 'de', 'es', 'pt'];

/** Whether a language code is one read aloud. */
export function isLang(code: string): code is Lang {
  return (LANGS as string[]).includes(code);
}

/** Where a voice is from: the catalogue's locale, a character's only when its description says. */
export type Accent = 'US' | 'UK' | 'FR' | 'DE' | 'ES' | 'MX' | 'BR';

export interface BuiltInVoice {
  /** phonon:everly */
  key: string;
  name: string;
  /** The language it speaks: its model's. */
  lang: Lang;
  gender: 'F' | 'M';
  accent?: Accent;
  /** A character voice: the marker's alone, not in the list readers pick from. */
  character?: true;
  /** How it sounds, and who it suits. */
  about: string;
}

const reader = (id: string, name: string, gender: 'F' | 'M', accent: 'US' | 'UK', about: string): BuiltInVoice => ({ key: `phonon:${id}`, name, lang: 'en', gender, accent, about });
const character = (id: string, name: string, gender: 'F' | 'M', accent: 'US' | 'UK' | null, about: string): BuiltInVoice => {
  const v: BuiltInVoice = { key: `phonon:${id}`, name, lang: 'en', gender, character: true, about };
  if (accent) v.accent = accent;
  return v;
};
/** A voice of another language: an everyday reader, as all of theirs are. */
const speaker = (lang: Lang, id: string, name: string, gender: 'F' | 'M', accent: Accent, about: string): BuiltInVoice => ({ key: `phonon:${id}`, name, lang, gender, accent, about });

export const VOICES: BuiltInVoice[] = [
  reader('everly', 'Everly', 'F', 'US', 'A middle-aged American woman, rounded and soft-edged, easy and relaxed. Suits calm grown women and narrators: mothers, teachers, storytellers.'),
  reader('miles', 'Miles', 'M', 'US', 'A young American man, resonant and decisive, with a wide range. Suits leading men: heroes, soldiers, brothers.'),
  reader('hadley', 'Hadley', 'F', 'US', 'A middle-aged American woman, settled, even and kind. Suits gentle grown women: nurses, aunts, healers.'),
  reader('trevor', 'Trevor', 'M', 'US', 'A middle-aged American man, buoyant over a resonant low core. Suits warm older men: fathers, innkeepers, uncles.'),
  reader('zoey', 'Zoey', 'F', 'US', 'An American woman, playful and upbeat. Suits lively young women: friends, students, chatterboxes.'),
  reader('easton', 'Easton', 'M', 'US', 'A young American man, punchy and close, his pitch lifting across a line. Suits eager young men: rivals, squires, hotheads.'),
  reader('juniper', 'Juniper', 'F', 'US', 'A young American woman, cheerful with real resonance, intimate when it turns quiet. Suits young heroines and sisters.'),
  reader('micah', 'Micah', 'M', 'US', 'A young American man, buoyant and high in energy. Suits excitable young men and older boys: jesters, sidekicks.'),
  reader('harper', 'Harper', 'F', 'US', 'An American woman, modern, confident and friendly. Suits capable women: agents, captains, colleagues.'),
  reader('russell', 'Russell', 'M', 'US', 'An American man, high-energy and pushing. Suits driven men: coaches, sergeants, zealots.'),
  reader('delia', 'Delia', 'F', 'US', 'A middle-aged American woman, low and grounded, quick to the point. Suits blunt or weary women: officers, matriarchs, cynics.'),
  reader('preston', 'Preston', 'M', 'US', 'A middle-aged American man, trim and focused over a steady low core. Suits men in charge: lawyers, officials, stern fathers.'),
  reader('maeve', 'Maeve', 'F', 'UK', 'A British woman, sparky and attentive, to the point with a smile. Suits brisk capable women: housekeepers, clerks, friends.'),
  reader('hugh', 'Hugh', 'M', 'UK', 'A middle-aged British man, soft and close, airy, sincere. Suits gentle older men and narrators: scholars, priests, kind fathers.'),
  reader('bryony', 'Bryony', 'F', 'UK', 'A middle-aged British woman, full and rich, relaxed and close. Suits warm grown women and narrators: mothers, landladies.'),
  reader('edwin', 'Edwin', 'M', 'UK', 'A middle-aged British man, efficient and firm, tidy in speech. Suits proper men: butlers, stewards, magistrates.'),
  reader('imogen', 'Imogen', 'F', 'UK', 'A British woman, bubbly and friendly, putting people at ease. Suits kind young women: maids, hostesses, best friends.'),
  reader('alfie', 'Alfie', 'M', 'UK', 'A young British man, punchy and forward, sitting high. Suits cheeky young men: thieves, apprentices, scamps.'),
  reader('pippa', 'Pippa', 'F', 'UK', 'A British woman, confident and upbeat. Suits bold women: adventurers, merchants, leaders.'),
  reader('spencer', 'Spencer', 'M', 'UK', 'A middle-aged British man, light and airy, slow and patient. Suits thoughtful or shy men: tutors, clerks, monks.'),
  reader('lottie', 'Lottie', 'F', 'UK', 'A young British woman, sparky with a wide range. Suits spirited young women: rebels, rivals, heroines.'),
  reader('toby', 'Toby', 'M', 'UK', 'A British man, sparky and attentive. Suits helpful men: assistants, guards, companions.'),
  reader('freya', 'Freya', 'F', 'UK', 'A young British woman, glossy and bubbly, fast. Suits girls nearly grown and chatty young women.'),
  reader('teddy', 'Teddy', 'M', 'UK', 'A young British man, sparky and quick, with range. Suits young men and older boys: students, pages, friends.'),
  reader('elodie-rose', 'Elodie-Rose', 'F', 'UK', 'A young British woman, sharp and enthusiastic, crisp. Suits girls and the youngest women: schoolgirls, apprentices.'),

  character('master-aldric', 'Master Aldric', 'M', 'UK', 'An old British wizard, around eighty: rich and resonant with an aged grain, warm and kindly, deliberate. Suits wise old men: wizards, mentors, hermits.'),
  character('fairy-godmother', 'Fairy Godmother', 'F', null, 'A kind woman in her sixties: a low, warm, velvety alto, cosy and soothing. Suits grandmothers, kind witches, old nurses.'),
  character('the-snow-queen', 'The Snow Queen', 'F', null, 'A regal, cold queen: a cool, crystalline mezzo, precise and quietly commanding. Suits queens, cold villainesses, sorceresses.'),
  character('fennick-the-young-elf', 'Fennick', 'M', null, 'A boy of about ten: a natural child’s voice, warm, earnest and wide-eyed. Suits boys and young children.'),
  character('captain-silas-blackwater', 'Captain Silas', 'M', 'UK', 'An old West Country pirate, about sixty: deep, gravelly and booming, roguish. Suits pirates, sailors, old rogues.'),
  character('sir-bramwell', 'Sir Bramwell', 'M', 'UK', 'A pompous middle-aged English knight: booming, plummy and theatrical, nervous underneath. Suits blowhards, nobles, comic knights.'),
  character('morwenna-of-the-deep', 'Morwenna', 'F', null, 'A woman in her thirties: a low, husky alto, almost whispered, slow and teasing. Suits seductresses, sirens, dangerous women.'),
  character('grub-the-ogre', 'Grub', 'M', null, 'A big, good-natured ogre: gruff, grainy and rumbling, slow, with warm humour. Suits giants, ogres, gentle brutes.'),
  character('old-mortlake', 'Old Mortlake', 'M', null, 'An old gravedigger: low, raspy and half whispered, melancholic, with heavy pauses. Suits old men of ill omen: gravediggers, ghosts, hermits.'),
  character('azgorath', 'Azgorath', 'M', null, 'An ancient demon: a cavernous, impossibly deep bass, calm and amused, with a hiss. Suits demons, dark lords, monsters that talk.'),
  character('vyrmathrax-the-ancient', 'Vyrmathrax', 'M', null, 'An ancient dragon: very low and resonant, gravelly, slow and unimpressed. Suits dragons, ancient beings, old gods.'),
  character('the-thing-under-the-stairs', 'The Thing', 'M', null, 'A monster in the dark: gravelly, breathy, a quiet threatening growl with a sneer. Suits creatures, horrors, the menacing unseen.'),

  speaker("fr", "noemie", "Noémie", "F", "FR", "A young woman’s voice. A young Parisian voice, warm and expressive with a quick playful pace and delicate high notes, a care specialist who stays bright and witty."),
  speaker("fr", "coralie", "Coralie", "F", "FR", "A young woman’s voice. A young Parisian voice, sweet and airy with fast, giggly girly charm, a bubbly assistant who makes every interaction feel light."),
  speaker("fr", "tiphaine", "Tiphaine", "F", "FR", "A middle-aged woman’s voice. Rounded, low-set tone with even phrasing and consonants that stay crisp through a handset."),
  speaker("fr", "maelys", "Maëlys", "F", "FR", "A young woman’s voice. A young French voice, energetic and enthusiastic with a welcoming, upbeat delivery, sparky and to the point for responsive support."),
  speaker("fr", "orianne", "Orianne", "F", "FR", "A middle-aged woman’s voice. Airy and higher-set, gently buoyant, with sincerity that holds through an apology."),
  speaker("fr", "solene", "Solène", "F", "FR", "A young woman’s voice. A young French voice, bright and high-pitched, warm and enthusiastic at a lively pace, a receptionist who greets everyone with delight."),
  speaker("fr", "augustin", "Augustin", "M", "FR", "A grown man’s voice. A curious, animated French adult voice that lights up when sharing an unexpected fact. Perfect for geeky explainers and trivia-driven dialogue."),
  speaker("fr", "arnaud", "Arnaud", "M", "FR", "A middle-aged man’s voice. Low and firm, quick to the point, consonants holding their shape at phone bandwidth."),
  speaker("fr", "jules", "Jules", "M", "FR", "A grown man’s voice. A lively, expressive French adult voice that lights up around topics it loves. Great for animated recommendations and high-energy dialogue."),
  speaker("fr", "baptiste", "Baptiste", "M", "FR", "A middle-aged man’s voice. Lively and expressive, with pitch that lifts and dips across a phrase and a playful edge to every line."),
  speaker("fr", "lucien", "Lucien", "M", "FR", "A middle-aged man’s voice. Rounded and settled, phrases landing softly, with an apology that sounds genuinely meant and good news that sounds like good news."),
  speaker("fr", "marius", "Marius", "M", "FR", "A grown man’s voice. An energetic, well-poised French adult voice with the confident assurance of a natural closer. Ideal for sales pitches and high-conviction content."),
  speaker("fr", "ninon", "Ninon", "F", "FR", "A middle-aged woman’s voice. Pitch that moves across a sentence, a rounded mid tone and a sense of humour kept well in check."),
  speaker("fr", "lilou", "Lilou", "F", "FR", "A young woman’s voice. A young Parisian voice, buoyant and tender with rippling laughter, a light-hearted support voice that smiles while it helps."),
  speaker("fr", "helene", "Hélène", "F", "FR", "An older woman’s voice. Deep and resonant, carrying authority through steadiness rather than volume, with diction that survives raised playback speed."),

  speaker("de", "nele", "Nele", "F", "DE", "A middle-aged woman’s voice. Rounded, open tone with gentle lift at the ends of phrases and an easy, flowing rhythm."),
  speaker("de", "jette", "Jette", "F", "DE", "A young woman’s voice. An upbeat young German voice with a light girlish tone and warm bounce, a chipper assistant who keeps things moving with a smile."),
  speaker("de", "annika", "Annika", "F", "DE", "A grown woman’s voice. A sparky, attentive German adult voice that gets to the point with a smile. Ideal for fast, efficient customer support and helpful voice assistants."),
  speaker("de", "jule", "Jule", "F", "DE", "A young woman’s voice. Open and cheerful, sitting high and close over music, with an airy lift that softens where the copy turns personal."),
  speaker("de", "lotta", "Lotta", "F", "DE", "A young woman’s voice. High forward energy with a close, present tone and crisp consonant attack that cuts through a music bed, plus real lift on the punchline."),
  speaker("de", "josefine", "Josefine", "F", "DE", "A middle-aged woman’s voice. Rounded and even in tone, sincere at the phrase ends, with consonants that hold up over a handset."),
  speaker("de", "anton", "Anton", "M", "DE", "A grown man’s voice. A vibrant, engaging German adult voice that makes every explanation feel personal. Built for product guides and walk-through assistants."),
  speaker("de", "mirko", "Mirko", "M", "DE", "A young man’s voice. Punchy and close-miked in feel, with hard edges on the consonants and a decisive drop on the final line."),
  speaker("de", "mats", "Mats", "M", "DE", "A grown man’s voice. A sparky, attentive German adult voice that gets to the point with a smile. Ideal for fast, efficient customer support and helpful voice assistants."),
  speaker("de", "henrik", "Henrik", "M", "DE", "A grown man’s voice. An easy-going, friendly German adult voice that puts callers instantly at ease. Great for onboarding assistants and warm concierge interactions."),
  speaker("de", "leon", "Leon", "M", "DE", "A grown man’s voice. A bright, welcoming German adult voice with the warmth of a great receptionist. Perfect for greeting customers and friendly front-line support."),
  speaker("de", "mika", "Mika", "M", "DE", "A young man’s voice. Punchy and to the point, with a firm, resonant core, clean word endings and real snap between loud and quiet."),
  speaker("de", "svea", "Svea", "F", "DE", "A young woman’s voice. Sparky and to the point, with clean consonant edges, brisk rhythm and a decisive drop on the final line."),

  speaker("es", "noa", "Noa", "F", "ES", "A young woman’s voice. A glossy, confident young Castilian Spanish voice with fast, girly charm and warmth, a bubbly assistant that makes every chat sparkle."),
  speaker("es", "lucia-sol", "Lucía-Sol", "F", "ES", "A young woman’s voice. A bouncy, chipper young Castilian Spanish voice with a cute upward lilt, bringing playful energy to friendly reception and support."),
  speaker("es", "candela", "Candela", "F", "ES", "A young woman’s voice. An enthusiastic, bubbly young Castilian Spanish voice, animated like a beauty guru mid-tutorial, adding fun energy to customer care."),
  speaker("es", "celia", "Celia", "F", "ES", "A young woman’s voice. Sparky and forward, light on the air but firm on every consonant, landing the final line without pushing."),
  speaker("es", "alba", "Alba", "F", "ES", "A young woman’s voice. A sweet, expressive young Castilian Spanish voice, soft and girly with lively emphasis, sparky and to the point for efficient support."),
  speaker("es", "alicia", "Alicia", "F", "ES", "A middle-aged woman’s voice. Rounded and softly resonant, settling low in the range, with phrases that land gently and an apology that sounds genuinely meant."),
  speaker("es", "marcos", "Marcos", "M", "ES", "A grown man’s voice. A confident, upbeat Peninsular Spanish adult voice with infectious energy. Perfect for proactive assistants and motivating customer success calls."),
  speaker("es", "borja", "Borja", "M", "ES", "A young man’s voice. Resonant and punchy, driving a rhythmic read that cuts over a loud music bed and lands squarely on the brand name."),
  speaker("es", "iker", "Iker", "M", "ES", "A grown man’s voice. An easy-going, friendly Peninsular Spanish adult voice that puts callers instantly at ease. Great for onboarding assistants and warm concierge interactions."),
  speaker("es", "nuno", "Nuno", "M", "ES", "A middle-aged man’s voice. Resonant and easy-going, with a relaxed mid-range delivery and a hint of playful lift at the end of phrases."),
  speaker("es", "izan", "Izan", "M", "ES", "A young man’s voice. Crisp consonant attack, forward energy and a punchy delivery that sits on top of a music bed."),
  speaker("es", "guillermo", "Guillermo", "M", "ES", "A middle-aged man’s voice. Low and resonant, settled in tone, with phrases that land softly and an apology that sounds genuinely meant."),
  speaker("es", "rebeca", "Rebeca", "F", "MX", "A young woman’s voice. Fuller and grounded in the low end, with hard consonant edges and a decisive punch saved for the brand name."),
  speaker("es", "regina", "Regina", "F", "MX", "A grown woman’s voice. A confident, upbeat Mexican Spanish adult voice with the natural assurance of a closer. Ideal for proactive assistants and sales-led customer interactions."),
  speaker("es", "danae", "Danae", "F", "MX", "A young woman’s voice. Sparky and punchy, with a light, airy top end, clean attack on every word and a brisk rhythm that lands the brand name."),
  speaker("es", "azucena", "Azucena", "F", "MX", "An older woman’s voice. Weighted lower register with steady authority that comes from calm rather than volume, and diction that survives raised playback speed."),
  speaker("es", "jimena", "Jimena", "F", "MX", "A young woman’s voice. Crisp consonant attack and a forward, sparky delivery that sits over a music bed, with pitch that lifts and drops inside a single line."),
  speaker("es", "ximena", "Ximena", "F", "MX", "A grown woman’s voice. A playful, expressive Mexican Spanish adult voice that turns everyday moments into stories. Great for engaging assistants and personable conversational AI."),
  speaker("es", "lalo", "Lalo", "M", "MX", "A young man’s voice. Fuller and rounder low end, concise phrasing and a decisive drop on the last line, with range to pull back for one clause and push again."),
  speaker("es", "aldo", "Aldo", "M", "MX", "A young man’s voice. Forward, close-miked energy with crisp consonant attack and pitch that climbs and drops across a line."),
  speaker("es", "yael", "Yael", "M", "MX", "A young man’s voice. Close, ringing tone with a grin in it, dropping right down for one clause then climbing into the payoff."),
  speaker("es", "ulises", "Ulises", "M", "MX", "A middle-aged man’s voice. Low and resonant, with a settled delivery and consonants that survive a handset."),
  speaker("es", "leonel", "Leonel", "M", "MX", "A middle-aged man’s voice. Velvety and even tempered, sincere when an apology is due and genuinely pleased when the news is good."),
  speaker("es", "nico", "Nico", "M", "MX", "A young man’s voice. Sparky and to the point, with clean articulation that cuts through a loud music bed and a brisk rhythm that follows the copy’s beats."),
  speaker("es", "nerea", "Nerea", "F", "ES", "A middle-aged woman’s voice. Rounded, lightly resonant tone with gentle lift at the end of phrases and an even, relaxed delivery."),

  speaker("pt", "manuela-lu", "Manuela-Lu", "F", "BR", "A young woman’s voice. A bright, sweet, chirpy young voice with breathless excitement and a constant smile, a warm receptionist who greets everyone like a friend."),
  speaker("pt", "isadora", "Isadora", "F", "BR", "A young woman’s voice. An upbeat young voice with a light girlish tone and warm bounce, quick and to the point, ideal for efficient, caring customer service."),
  speaker("pt", "debora", "Débora", "F", "BR", "A middle-aged woman’s voice. Low-set and resonant, with firm even phrasing and short decisive sentences."),
  speaker("pt", "rafaela", "Rafaela", "F", "BR", "A young woman’s voice. A spirited young voice with bell-like clarity and joyful bounce, narrating like the best sleepover ever, a light, fun personal assistant."),
  speaker("pt", "clarice", "Clarice", "F", "BR", "An older woman’s voice. Quiet authority in a deep, resonant lower range, even in dynamics and firm at the end of every sentence."),
  speaker("pt", "flavia", "Flávia", "F", "BR", "A middle-aged woman’s voice. Compact, resonant timbre with crisp consonants and focused, forward phrasing."),
  speaker("pt", "davi", "Davi", "M", "BR", "A grown man’s voice. A confident, upbeat Brazilian Portuguese adult voice with infectious energy. Perfect for proactive assistants and motivating customer success calls."),
  speaker("pt", "igor", "Igor", "M", "BR", "A middle-aged man’s voice. Lifted and lively, pitch moving across a phrase, articulation quick and tidy."),
  speaker("pt", "kaua", "Kauã", "M", "BR", "A young man’s voice. Sparky and close, with clean attack, brisk rhythm and a decisive push on the final clause that cuts over a loud music bed."),
  speaker("pt", "vitor", "Vitor", "M", "BR", "A middle-aged man’s voice. Lean and focused, with light pitch movement and a tidy rhythm that stays on point."),
  speaker("pt", "otavio", "Otávio", "M", "BR", "An older man’s voice. Low, chest-resonant and settled, with even dynamics and real pauses that hold a paragraph together."),
  speaker("pt", "marcelo", "Marcelo", "M", "BR", "A middle-aged man’s voice. Low and grounded, consonants firm, phrases short and sure of themselves."),
];

/**
 * What each voice's sample says, in three parts to hear one at a time: a greeting, a line of a
 * story, and a question, so its tone, its pace and how it rises and falls can all be heard before
 * picking it.
 */
export type SamplePart = 'greeting' | 'narration' | 'question';
export const SAMPLE_PARTS: SamplePart[] = ['greeting', 'narration', 'question'];
/** The sample's three parts in each language, as its voices say them (server/src/speech/clips.ts makes the clips the app plays). */
export const SAMPLES: Record<Lang, Record<SamplePart, string>> = {
  en: {
    greeting: "Hello, I'll be reading to you today.",
    narration: 'It was the best of times, it was the worst of times, it was the age of wisdom, it was the age of foolishness.',
    question: 'Shall we turn the page, and see what happens next?',
  },
  fr: {
    greeting: 'Bonjour, c’est moi qui vous lirai aujourd’hui.',
    narration: 'Longtemps, je me suis couché de bonne heure, et parfois, à peine ma bougie éteinte, mes yeux se fermaient si vite que je n’avais pas le temps de me dire que je m’endormais.',
    question: 'Et si nous tournions la page, pour voir ce qui se passe ensuite ?',
  },
  de: {
    greeting: 'Hallo, heute lese ich Ihnen vor.',
    narration: 'Als Gregor Samsa eines Morgens aus unruhigen Träumen erwachte, fand er sich in seinem Bett zu einem ungeheueren Ungeziefer verwandelt.',
    question: 'Wollen wir umblättern und sehen, was als Nächstes geschieht?',
  },
  es: {
    greeting: 'Hola, hoy seré yo quien te lea.',
    narration: 'En un lugar de la Mancha, de cuyo nombre no quiero acordarme, no ha mucho tiempo que vivía un hidalgo de los de lanza en astillero.',
    question: '¿Pasamos la página, a ver qué sucede después?',
  },
  pt: {
    greeting: 'Olá, hoje sou eu quem vai ler para você.',
    narration: 'Uma noite destas, vindo da cidade para o Engenho Novo, encontrei no trem da Central um rapaz aqui do bairro, que eu conheço de vista e de chapéu.',
    question: 'Vamos virar a página e ver o que acontece depois?',
  },
};

/** A built-in voice of a model, by its id there (everly). */
export const builtInVoice = (model: VoiceModel, id: string) => VOICES.find((v) => v.key === `${model}:${id}`);

/** A model's voices, by their id there. */
export const voicesOf = (model: VoiceModel) => VOICES.filter((v) => v.key.startsWith(`${model}:`));

/** A voice's id in its model: everly for phonon:everly. */
export const voiceId = (v: BuiltInVoice) => v.key.split(':')[1];

/** The voices readers pick from: all but the characters, every language's. */
export const READERS = VOICES.filter((v) => !v.character);

/** A language's voices, readers first. */
export const voicesIn = (lang: Lang) => VOICES.filter((v) => v.lang === lang);

/** The voices readers pick from in a language. */
export const readersIn = (lang: Lang) => READERS.filter((v) => v.lang === lang);

/** The language a voice speaks, by its key; null for a key that isn't one of these voices. */
export function langOf(key: string): Lang | null {
  const v = VOICES.find((x) => x.key === key);
  if (!v) return null;
  return v.lang;
}

/** A built-in voice's file in voice-files.json. */
export const voiceFile = (v: BuiltInVoice) => `phonon-${voiceId(v)}`;

/** A language's model files in voice-files.json: English's as named before there were others. */
export function modelFiles(lang: Lang) {
  if (lang === 'en') return { model: 'phonon', tokenizer: 'phonon-tokenizer', config: 'phonon-config' };
  return { model: `phonon-${lang}`, tokenizer: `phonon-${lang}-tokenizer`, config: `phonon-${lang}-config` };
}

/** The voices from before ADR 0005, Piper's and Kokoro's: whose voice each was, and its accent. */
const OLD: Record<string, string> = {
  'piper:kristin': 'FUS', 'piper:norman': 'MUS', 'piper:cori': 'FUK', 'piper:northern': 'MUK', 'piper:ljspeech': 'FUS',
  'piper:ryan': 'MUS', 'piper:amy': 'FUS', 'piper:alan': 'MUK', 'piper:jenny': 'FUK', 'piper:john': 'MUS',
  'piper:lessac': 'FUS', 'piper:bryce': 'MUS', 'piper:alba': 'FUK', 'piper:joe': 'MUS', 'piper:hfc_female': 'FUS',
  'piper:hfc_male': 'MUS', 'piper:kara': 'FUS', 'piper:mike': 'MUS', 'piper:maria': 'FUS', 'piper:mark': 'MUS',
  'piper:rose': 'MUS', 'piper:michael_s': 'MUS', 'piper:owlivia': 'FUS', 'piper:james': 'MUS', 'piper:jennifer': 'FUS',
  'piper:steve': 'MUS', 'piper:emily': 'FUK', 'piper:paul': 'MUS', 'piper:martin': 'MUK', 'piper:progressing': 'MUS',
  'kokoro:af_heart': 'FUS', 'kokoro:am_michael': 'MUS', 'kokoro:bf_emma': 'FUK', 'kokoro:bm_george': 'MUK',
  'kokoro:af_bella': 'FUS', 'kokoro:af_nicole': 'FUS', 'kokoro:am_fenrir': 'MUS', 'kokoro:af_aoede': 'FUS',
  'kokoro:am_puck': 'MUS', 'kokoro:af_kore': 'FUS', 'kokoro:bm_fable': 'MUK', 'kokoro:af_sarah': 'FUS',
  'kokoro:bf_isabella': 'FUK', 'kokoro:af_alloy': 'FUS', 'kokoro:af_nova': 'FUS', 'kokoro:iris': 'FUS',
  'kokoro:owen': 'MUS', 'kokoro:clara': 'FUS', 'kokoro:felix': 'MUS', 'kokoro:maya': 'FUS', 'kokoro:miles': 'MUS',
  'kokoro:nora': 'FUS', 'kokoro:oscar': 'MUS', 'kokoro:lena': 'FUS', 'kokoro:hugo': 'MUK', 'kokoro:esme': 'FUK',
  'kokoro:rhys': 'MUK', 'kokoro:ada': 'FUK', 'kokoro:jasper': 'MUK', 'kokoro:silas': 'MUK',
};

/** The Phonon voice each kind of old voice becomes: the first reader of that kind. */
const NEW_FOR_OLD: Record<string, string> = {
  FUS: 'phonon:everly',
  MUS: 'phonon:miles',
  FUK: 'phonon:maeve',
  MUK: 'phonon:hugh',
};

/**
 * The voice a pick from before ADR 0005 (piper:kristin, kokoro:af_heart) becomes. A key that is
 * already a Phonon voice stays; anything else (an upload, a voice since gone) gives null.
 */
export function phononFor(key: string): string | null {
  if (VOICES.some((v) => v.key === key)) return key;
  const kind = OLD[key];
  if (!kind) return null;
  return NEW_FOR_OLD[kind];
}
