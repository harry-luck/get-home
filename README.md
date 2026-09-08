# Get home

Live departures for a fixed set of direct journeys home, showing how long until you have to walk out of the door.

![Get home](screenshots/overview.png)

## Setup

1. **Get a key**:
   - Create an account at [raildata.org.uk](https://raildata.org.uk/).
   - Open 'Data Product Catalogue' and search for `LDBWS`.
   - Subscribe to 'Live Departure Board Web Service (LDBWS) - Public', then accept its licence.
   - Open 'My Subscriptions' and select the product.
   - Open 'Specification'.
   - Copy the 'Consumer key'. Do not use the 'Consumer secret'.
2. **Add the site to your home screen**:
   - Open the deployed GitHub pages site in Safari.
   - 'Share' → 'Add to Home Screen'.
   - Open the app from the home screen shortcut.
3. **Fill in config**:
   - Enter your API key.
   - Enter routes home, one row per route. Use three-letter station codes ([look them up](https://www.nationalrail.co.uk/stations/)), direct trains only.

## Deploy

One-time setup: Settings → Pages → Deploy from a branch → `main` → `/(root)`.

After that, `git push` to `main`.
