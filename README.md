# Get home

Live departures for a fixed set of direct journeys home, showing how long until you have to walk out of the door.

## Setup

1. **Get a key**: [raildata.org.uk](https://raildata.org.uk/) → Data Product Catalogue → search `LDBWS` → subscribe to Live Departure Board Web Service (LDBWS) - Public → My Subscriptions → Specification → Consumer key (not the Consumer secret).
2. **Add the site to your home screen**, then open it from there. 
3. **Fill in the form**: your key, then one row per route. Three-letter station codes ([look them up](https://www.nationalrail.co.uk/stations/)), direct trains only.
4. Open 'Back up or restore' and copy that text into your password manager.

## Deploy

One-time setup: Settings → Pages → Deploy from a branch → `main` → `/(root)`. After that, `git push` to `main`.
