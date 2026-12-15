SERMON ARCHIVE
==============

Files
  index.html                    the page
  index-sermonArchiveCSS.css    styles
  index-sermonArchiveJSS.js     the site's code
  build_sermons.py              turns your sermon files into the data the site reads
  sermons/                      put your sermon .txt / .md files here
  data/                         created by build_sermons.py (do not edit by hand)

Adding or changing sermons
  1. Put the files in the sermons/ folder (subfolders are fine).
  2. Run:  python3 build_sermons.py
  3. Upload index.html, the .css, the .js and the whole data/ folder to your host.
     (build_sermons.py and sermons/ do not need to be uploaded.)

Each sermon file starts with these lines, then a blank line, then the transcript.
Labels are not case sensitive and these alternates also work:
  Title             (or Sermon Title)
  Date              (2002-09-22, or "September 22, 2002")
  Source            (or Church)
  Speaker           (or Pastor)
  Main Scripture Passage   (or Scripture Passage, Scripture)
  Series
  Category          (Sermon, Sunday School, ...)
  Length
  Link              (or Podcast Link; a full https:// address)
Fields may be left blank. If Date is missing, the date at the start of the
file name (2002-09-22-...) is used.

Trying it on your own computer
  Open a terminal in this folder and run:  python3 -m http.server
  then visit http://localhost:8000
  (Opening index.html by double-clicking will not work; browsers block it
  from reading the data files.)

Searching
  Words in the sermon   grace              sermons containing the word
                        love lord          sermons containing both words
                        "confess your sins"  the exact phrase
                        forgiv*            forgive, forgiven, forgiveness ...
  Scripture passage     James 5:14         finds a sermon on James 5:13-16
                        1 Cor 11           book abbreviations work
                        Matthew 6          finds a sermon on Matthew 5-7
  Words match whole words, so "sin" does not find "sins"; use sin* for both.
