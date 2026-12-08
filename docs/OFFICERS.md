# Club officer profiles

Open **Admin → Club officers** to add, edit, remove, or reorder profiles on the About page. Changes go live when saved. Name and role are required; the bio and portrait are optional. Existing portraits are kept unless you replace or remove them. New portraits accept JPG, PNG, or WebP up to 8 MB; the server resizes and converts them to WebP with ImageMagick.

On first launch, the site creates `officers.sqlite` inside `GALLERY_DATA_DIR` and seeds the three existing profiles in their current order. It does not reseed if all officers are removed. The database includes uploaded portraits and should be backed up with the rest of the site's persistent data, including any SQLite sidecar files as described in `GALLERY_DATA.md`. The original portraits are bundled in `public/assets/team/`.

Express renders `/About_Us.html` using the saved roster. If a reverse proxy serves files directly, forward `/About_Us.html`, `/officer-portraits/`, and `/api/admin/officers` (including subpaths) to Express. Allow room for multipart overhead above the 8 MB portrait cap on the officer write routes.
