# Stock inventory monitor

Web page for tracking Northwind warehouse stock levels and spotting items that need reordering. Built with plain HTML, CSS, and JavaScript without frameworks, libraries, or build tools.

## How it works

The app loads all products, categories, and suppliers from the public Northwind OData V4 service (`https://services.odata.org/V4/Northwind/Northwind.svc/`) using `async/await` and `fetch`. Because Northwind caps responses at 20 rows per page, `fetchAllODataPages()` follows `@odata.nextLink` until all 77 products are loaded.

Each product is wrapped in the `Product` class (`app.js`), which exposes `needsReorder()` (returns `true` when the item is not discontinued and `unitsInStock <= reorderLevel`) and a `stockValue` getter (`unitPrice * unitsInStock`). Both the table and the summary metrics above it read directly from these instances, so totals recalculate whenever you filter by category, toggle "Needs reorder only", search by name, or sort by price and stock. Active filters also stay in sync with URL query parameters.

## Project files

- `index.html` - page markup
- `styles.css` - responsive layout and table/card styles (tested at 1280px and 375px)
- `app.js` - OData fetching, `Product` class, filtering, sorting, and DOM updates
- `sql/queries.sql` - the three SQL queries from section 4 of the task
- `AI_NOTES.md` - notes on using AI during the task
- `README.md` - project overview and run instructions

## Running locally

Since there is no build step, serve the folder with any static HTTP server:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000` in your browser.

To check `sql/queries.sql`, load the Northwind tables (`Products`, `Categories`, `Suppliers`) into SQLite or another SQL database and run the three queries in order.

## What I skipped

- Automated unit tests (would require pulling in a test framework or runner, which goes against the zero-dependency setup; tested the app in headless Chromium instead)
- CSV export for filtered rows

## Time spent

Around 4 hours in total, covering the OData pagination check, UI and `Product` class implementation, 375px mobile layout, SQL queries, and browser verification.
