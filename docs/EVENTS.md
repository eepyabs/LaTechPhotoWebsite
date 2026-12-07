# Club events

Sign in at `/admin.html`, choose **Manage events**, then **New event**. Enter a title, start and end in Ruston (Central Time), a location, and an optional description. Publishing makes the event public immediately. Admins can edit or delete events from the same panel. The public list shows upcoming and in-progress events; completed events stay in the admin list.

Visitors can choose **Add to calendar (.ics)** for any dated event, then open or import the downloaded file in their calendar. An imported file is a snapshot, not a subscription: later edits or deletions on the website do not automatically change a visitor's calendar. The existing weekly meeting notice stays visible separately because it does not specify dated occurrences or an end time.

The server creates `events.sqlite` inside `GALLERY_DATA_DIR` on startup. No CLI setup or new dependencies are needed. Include it in the existing whole-directory backup procedure in `GALLERY_DATA.md`. The gallery and account databases are unchanged.
