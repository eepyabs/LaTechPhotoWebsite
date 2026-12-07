# Club events

Choose **Log in** in the site header. An administrator sees an **Admin** link after signing in. From there choose **Manage events**, then **New event** or **Edit**. Enter start and end in Ruston (Central Time), a title, a location, and an optional description.

Events default to **Does not repeat**. Choose **Every other week** as a shortcut, or choose **Daily**, **Weekly**, or **Monthly** and enter an interval (for example, every 3 weeks). The event's start date is the first occurrence; **Repeat through** is inclusive, up to 366 days later. Monthly events use the starting day of the month and skip months that do not have that day. Repeats keep the same Central start time and elapsed duration. Editing or deleting changes the whole series on the site. The public list is ordered by the next or in-progress occurrence; finished series stay in the admin list.

Visitors can choose **Add to calendar (.ics)** for any dated event, then open or import the downloaded file in their calendar. For a repeating event, the download includes the entire series. An imported file is a snapshot, not a subscription: later edits or deletions on the website do not automatically change a visitor's calendar. The old hardcoded meeting notice is no longer shown. To list a regular meeting, publish it from the admin panel with the actual start, end, and schedule.

The server creates `events.sqlite` inside `GALLERY_DATA_DIR` on startup. No CLI setup or new dependencies are needed. Include it in the existing whole-directory backup procedure in `GALLERY_DATA.md`. The gallery and account databases are unchanged.
