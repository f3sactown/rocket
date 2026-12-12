-- F3 South Fork: F3 wording and colors, reading its own Google Sheet. The sheet isn't public: it's
-- shared with Rocket's Google account, so only the nightly sync can read it (see "Private sheets"
-- in the README). Its Sites tab names each AO "Name" and marks retired ones in "Retire"; its
-- Master Data names the AO "Site Name" and the date "Formula".
insert into public.regions (name, sheet_id, language, config, created_by)
select
  'F3 South Fork',
  '1Wc58fAiGF7HxcM5Od0g7h-g3-no6XvzTNld68j-kfWw',
  'f3',
  '{
    "sites": {
      "sheet": "Sites", "ao": "Name", "address": "Address", "location": "Location",
      "day": "Day", "time": "Time", "retired": "Retire"
    },
    "roster": { "sheet": "Roster", "name": "F3 Name" },
    "attendance": {
      "sheet": "Master Data", "date": "Formula", "ao": "Site Name", "pax": "PAX Name",
      "post": "Post", "q": "Q"
    }
  }'::jsonb,
  null
where not exists (select 1 from public.regions where name = 'F3 South Fork');
