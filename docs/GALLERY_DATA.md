# Gallery: single-server setup

The website and Discord bot share `gallery.sqlite` and an `images/` directory on **local persistent disk**, outside the checkout. SQLite stores metadata, not image bytes. `/gallery-data` and `/gallery/images/<filename>` continue to serve the existing gallery. The original `public/gallery` is a one-time seed, not the live catalog.

## Cut over an existing server

1. Stop the old bot (freeze approvals). Back up the **server's actual** `public/gallery/` including ignored images and the current `photos.json`, plus `picaudit/` for pending submissions. Do this before pulling either repo, especially if the manifest was marked skip-worktree. Do not replace the server manifest with the sample from a fresh checkout.
2. Install the updated website and `photoclub` bot together. Use Node 24 or newer for both, and ImageMagick for the bot. Run both as the same unprivileged service user or arrange shared write permissions. Set the same absolute `GALLERY_DATA_DIR` in both service configurations, e.g. `/var/lib/latech-photo-gallery`. Provision that directory on the persistent disk. Set `WEBSITE_DIR` on the bot to this website checkout. Without `GALLERY_DATA_DIR`, the default is `~/.local/share/latech-photo-gallery` **of the process user**.
3. Ensure the backed-up server gallery is present under `public/gallery/`. From the website checkout, as the service user with that environment, run `npm run gallery:init`. Check the reported count against the live manifest. Missing files or conflicting IDs abort the import; fix the source and retry. Existing files are never removed. After a successful import, restarting or rerunning does not reread the JSON. Website startup uses the same initializer.
4. Start the updated website, check `/gallery-data` and open a preview and full-size photo. Start the updated bot. Approve one test submission and check the gallery and random-photo command. Never run the JSON-writing bot against the migrated site. If using a reverse proxy, forward `/gallery-data` and `/gallery/` to Express; do not serve those paths directly from the old checkout.

## Enable the admin photo audit on an existing SQLite installation

1. Stop both services and back up the current gallery and **existing** audit directory. Update both checkouts before restarting either process. The updated bot imports `audit-store.js` from `WEBSITE_DIR`; do not run an older bot against the queue while website review is enabled.
2. Both processes default to the same website checkout’s `picaudit/` directory. If the bot already sets `GALLERY_AUDIT_DIR`, set that same absolute path on the website, too. To move the queue, copy the whole directory while both processes are stopped. Keep `submissions.json` and the pending photo files together. Run both services as the same unprivileged user with access to that directory and ImageMagick on `PATH`.
3. Start both services. Sign in as a website admin and open **Admin → Photo audit**. Check that the same existing submissions appear there and in Discord’s `/audit`. Review a test submission, then confirm it disappears from the pending lists in both places.

## Website submissions

Signed-in members and admins can open **Account → Submissions** to send one JPG, PNG, or WebP at a time (up to 32 MB), with a title and photographer credit. The website uses ImageMagick to reduce files larger than 4 MB to WebP before saving them, starting at a 3,200 px long edge and lowering the size if needed to stay under 4 MB. Files already under the target keep their original bytes. Discord’s upload limit is unchanged. If there is a reverse proxy, allow a request body of at least 33 MB on this route to accommodate multipart overhead. The website records the signed-in username as the submitter and adds the photo to the same private queue as Discord uploads. Each account can have up to 10 website uploads awaiting review. Submitting does not publish anything; use **Admin → Photo audit** or Discord’s `/audit` to review it.

## Publishing

The website and bot share one moderation queue. Approving from either one stages the full JPEG and WebP preview, publishes both to the SQLite-backed gallery, then removes the pending entry. Rejecting removes the pending entry without publishing. Failed conversions leave the submission pending. Already-posted Discord review cards can remain in the channel, but their buttons cannot review the same submission a second time. Pending images are only served through the signed-in admin API, not through the public gallery.

## Back up, restore, roll back

For a simple consistent backup, stop **both** services and copy the **entire** `GALLERY_DATA_DIR` (including all SQLite sidecar files and `images/`) and the audit directory to a dated backup on another disk. Restart the services. Do not copy just the SQLite file while the services are writing. Schedule backups in your server’s backup system; the application does not schedule them.

To test a restore, unpack to a new private directory, point `GALLERY_DATA_DIR` there and run `npm run gallery:init`. Verify the count, previews and originals on a separate port before switching both services. Keep the pre-migration backup. To roll back **before new approvals**, stop both services and restore both old code versions, the old manifest, images and queue together. After new approvals, preserve the SQLite store and reconcile those additions first: the old manifest has no record of them.
