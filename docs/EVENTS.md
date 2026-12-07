# Club events

Choose **Log in** in the site header. An administrator sees an **Admin** link after signing in. From there choose **Manage events**, then **New event** or **Edit**. Enter start and end in Ruston (Central Time), a title, a location, and an optional description.

Events default to **Does not repeat**. Choose **Daily**, **Weekly**, or **Every two weeks** to reveal **Repeat through**. The first occurrence is the start date above, and the repeat-through date is inclusive (up to 366 days later). Repeats keep the same Central start time and elapsed duration. Editing or deleting changes the whole series on the site. The public list shows the next or in-progress occurrence; finished series stay in the admin list.

Visitors can choose **Add to calendar (.ics)** for any dated event, then open or import the downloaded file in their calendar. For a repeating event, the download includes the entire series. An imported file is a snapshot, not a subscription: later edits or deletions on the website do not automatically change a visitor's calendar. The existing weekly meeting notice stays visible separately because it does not specify dated occurrences or an end time.

The server creates `events.sqlite` inside `GALLERY_DATA_DIR` on startup. No CLI setup or new dependencies are needed. Include it in the existing whole-directory backup procedure in `GALLERY_DATA.md`. The gallery and account databases are unchanged.
