# Mushi

A small shared free-time calendar for two players. Each player adds the times
they are busy; the app shows when both are free.

- `site/` is the whole app: plain HTML, CSS and JavaScript, no build step.
- `supabase/migrations/` holds the database setup. All data sits in a private
  schema; the app can only reach it through passcode-checked functions.
- `netlify.toml` publishes `site/` and sets privacy headers (no indexing, no
  referrers, no third-party requests).

The code contains no names, places or schedules. Players pick code names in the
app, and everything they enter is stored only in the database.
