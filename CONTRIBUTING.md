# Contributing

## Something is wrong in the city

Use **Copy view link** on the map and paste the link into an issue, or name the street and what stands there. Say what it should
look like; a photo of your own helps. If the mistake is in the source (a crossing missing in
OpenStreetMap, say), it is best corrected there, and comes here with the next update of the data.

## Changing something

1. Build two square kilometres, in about a minute ([how](docs/local-preview.md)), and look at your
   change there.
2. Run the checks, with Chrome or Chromium installed (`CHROME` names it if it isn't `chromium`):

   ```sh
   node --test tools/*.test.mjs
   python3 -m unittest discover -s source -p '*_test.py'
   node tools/smoke.mjs public-area
   ```

3. Open a pull request, with a picture before and after if the change can be seen. GitHub builds the
   whole city and checks it ([what fails it](docs/development.md#checks)).

What to keep to:

- **By a rule where there can be one.** A fix for one crossing is a better rule for all of them: nothing is
  moved, hidden or special-cased at one spot. What only exists for a few things, such as a photo scan of a
  statue under an open licence, may be added one by one, placed by a rule from the open data
  ([source/sculptures.py](source/sculptures.py)).
- **Open data only**, under terms that allow publishing what is made from it. A new source goes into
  [the list](docs/data-sources.md) and into `tiles/index.json`, which the scripts write.
- **Fast on a phone.** Say what a new layer adds in downloads, draw calls and triangles
  ([how to measure](docs/development.md#checks)).
- **Changes to `tiles/` on their own**, and only when the data gains by it: each new version of a file
  stays in the repository's history. The buildings, ground, bridges, rails, street furniture, doors and the timetable need
  none: a change to their scripts is enough, and GitHub makes them, for the pull request too. For the ground that
  takes an hour or so, so try it on a square or two first ([Updating the data](docs/updating-data.md)).

[AGENTS.md](AGENTS.md) has the details on working with the sources, geometry, streaming and measuring, for
people as well as for coding agents. Code you contribute is under the [MIT License](LICENSE).
