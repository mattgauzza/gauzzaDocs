<div align="center">

<img src="site/icon.svg" width="88" alt="">

# gauzzaDocs

**Docs, sheets, slides, designs and PDFs on your own PC. Your AI agents edit them while you watch, and you comment back in the doc.**

![platform](https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-3d4450)
![agents](https://img.shields.io/badge/agents-Claude%20·%20Codex%20·%20Gemini%20·%20Copilot-d97757)
![license](https://img.shields.io/badge/license-MIT-3fa33f)
![account](https://img.shields.io/badge/account-none%20needed-0f9d58)

[Install](#install) · [The gdocs tool](#the-gdocs-command-line-tool) · [Designs](#designs) · [Plugins](#plugins) · [Tour](https://mattgauzza.github.io/gauzzaDocs/)

![A Markdown plan open in gauzzaDocs with Claude, Codex, Gemini and Copilot listening. Their comments sit beside the text they're about, and a question for the person is marked Needs you.](site/media/agents-comments.png)

</div>

gauzzaDocs is a desktop editor for documents, spreadsheets, PDFs and any text or code file. It works like Google Docs
and Sheets and keeps everything in tabs on your own PC. It comes with a command line tool, `gdocs`, that AI agents use to
read and edit the same files while you watch. You can comment back to the agent from inside the doc.

There's a short tour with screenshots at [mattgauzza.github.io/gauzzaDocs](https://mattgauzza.github.io/gauzzaDocs/).

- Documents look like Google Docs, with real pages, the usual toolbar, comments and an outline. They open and save as
  Word, Markdown or HTML and export to PDF.
- Markdown files (which is mostly what AI writes) have Edit, Read, Split and Source views. Front matter, tables, task
  lists and code blocks come back out the same way they went in. For an editorial layout with a cream page,
  serif type and display quotes, put `theme: article` in the file's YAML front matter and choose Read or Split.
- Spreadsheets have formulas, merged cells, conditional formatting and charts. Use **Data** in the toolbar to sort
  or filter records, remove duplicates, add dropdowns and checkboxes, validate numbers, or protect cells against
  accidental edits. **Data → Pivot table** creates a summary sheet. Choose **Refresh pivot table** on that sheet
  to rebuild it from its source range. Excel sees the summary as ordinary cells. Pivot settings, checkboxes and
  protected ranges reopen in gauzzaDocs through workbook metadata.
- Use **Data → Convert to table** to give each column a type. Use **Save filter view** to name a set of column filters
  and **Filter views** to apply it later. Dropdowns can show colored chips and allow multiple selections.
  Tables, saved views and chip settings are stored in gauzzaDocs metadata.
- Formulas include `SUMIFS`, `COUNTIFS`, `FILTER`, `SORT` and `UNIQUE`. For example, `=SORT(UNIQUE(A2:A50))`
  lists distinct values in order. Leave the result area empty so the formula can expand. Use XLSX to keep formatting and sheet settings.
  They open and save as Excel, CSV or TSV.
- PDFs let you change the text that's already there, fill in forms and sign them. You can also add text, highlights,
  drawing or whiteout. Pages can be rotated, reordered or deleted.
- Designs (`.gdesign`) hold layered pictures and diagrams that agents build. They export to SVG with the layers, PNG
  or PDF, and you can draw them by hand too.
- Every other file opens in a code editor that works like Notepad++. Plugins add formatters, previews and commands.
- Files stay normal files on your PC. There's no account and nothing gets uploaded.

My email app [Qmail](https://github.com/mattgauzza/quickMail) works the same way for mail.

## Why I built it

I don't have an Office subscription. LibreOffice and OpenOffice feel ancient, slow and hard to use. I wanted something
that feels like Google Docs but runs on my own computer.

I also wanted a real connection to my AI. When an agent edits a doc for me, I want to watch it happen. And if I leave a
comment or change something, that should stream straight back to the agent so it can keep going.

So gauzzaDocs is an editor that feels like Google Docs plus a command line tool agents use to work in the same files
with you.

## Install

Download the latest installer from the [Releases page](https://github.com/mattgauzza/gauzzaDocs/releases/latest).

On Windows, run `gauzzaDocs-Setup-x.y.z.exe`. It installs for your user only and doesn't ask for an administrator. The
installer isn't code signed, so Windows may show "Windows protected your PC". Choose More info, then Run anyway.

On a Mac with Apple Silicon, the quickest way is one line in Terminal. It downloads the latest version, checks it,
puts it in Applications and opens it, with no security warning:

```
curl -fsSL https://mattgauzza.github.io/gauzzaDocs/install.sh | bash
```

Run the same line again to update. If you use Homebrew, `brew install --cask mattgauzza/tap/gauzzadocs` works too
and `brew upgrade` keeps it current. Homebrew marks the app as downloaded, so the first time you open it you get the
Open Anyway step below. If you'd rather use the .dmg:

1. Open `gauzzaDocs-x.y.z-mac-arm64.dmg` and drag gauzzaDocs into Applications.
2. Open gauzzaDocs from Applications. The app isn't signed with a paid Apple certificate yet, so macOS says it can't
   verify the developer. Click Done, not Move to Trash.
3. Open System Settings, then Privacy & Security, and scroll down to Security. Next to the message about gauzzaDocs,
   click Open Anyway and confirm with your password or Touch ID.

You only do this once. After that gauzzaDocs opens normally.

If macOS says gauzzaDocs "is damaged and can't be opened", click Cancel, not Move to Trash. The app isn't damaged: macOS
says this about apps it can't verify. Run `xattr -cr /Applications/gauzzaDocs.app` once in Terminal, then open it again.

Signing the Mac app takes an Apple developer account, which costs $99 a year. Once that's covered, these steps go away
for everyone. If you'd like to help, you can chip in once or monthly on [Ko-fi](https://ko-fi.com/mattgauzza).

On Linux, install `gauzzaDocs-x.y.z-linux-amd64.deb` with `sudo apt install ./gauzzaDocs-*.deb`, or use the AppImage.

The first time it starts, the app puts the `gdocs` command on your PATH. If another program already uses that name,
gauzzaDocs leaves it alone and you can use `gauzzadocs` instead. Nothing else needs installing.

The first time you open the app it walks you through three optional steps. You can pick gauzzaDocs as the default app
for your documents, connect your AI agents and set up your writing voice. It's under Help if you skip it.

Updates are automatic on Windows and with the Linux AppImage. The app checks GitHub when it starts and every half hour,
downloads new versions in the background (the tab strip shows how far along it is) and then shows a green download
button there. Click it to restart into the new version, or just close the app and it updates then. If a download fails,
Help says so and can try again, and `update.log` in the `.gauzzadocs` folder has the details. On a Mac the app doesn't update itself yet: download the
new `.dmg` from the Releases page and replace the app in Applications.

## The gdocs command line tool

```
gdocs status                              # is the app running and what's open
gdocs read report.md                      # docs as Markdown, sheets as CSV, PDFs as text
gdocs append report.md "## Next steps" --live   # opens it in the app and types it in while you watch
gdocs replace report.md "Q3" "Q4" --all   # keeps the formatting around each match
gdocs doc insert report.md --after "Summary" --md "A new paragraph."
gdocs doc orientation report.docx landscape             # page orientation; --page 3 --live for one page
gdocs doc page-setup report.docx --size a4 --margins 0.75   # paper size, margins, page color
gdocs doc page-setup book.docx --size 6x9in                  # or any size, in in, mm, cm or pt
gdocs new doc Flyer --size a4 --orientation landscape        # a new doc on any paper
gdocs sizes                                                  # the presets docs and designs share
gdocs doc chart report.docx sales.xlsx --chart chart1   # a chart that stays linked to the sheet
gdocs doc design report.docx logo.gdesign             # a design artboard that stays linked to the design
gdocs sheet set budget.xlsx B7 "=SUM(B2:B6)"
gdocs sheet format budget.xlsx A7:D7 --bold
gdocs pdf text contract.pdf --pages 1-3
gdocs pdf highlight contract.pdf --page 2 --x 72 --y 140 --w 300 --h 14
gdocs pdf replace-text invoice.pdf "1,250 USD" "1,400 USD"
gdocs pdf fill application.pdf name="Jamie Chen" agree=true
gdocs format data.json --with json-tools.pretty
```

When the app is running and the file is open, edits go straight into the open editor. You see them happen, the agent's
name shows at the top and Ctrl+Z undoes them. When the file isn't open, the tool edits it on disk. `--live` opens the
file first and `--offline` always edits the copy on disk.

Every command takes `--json`, and errors exit non zero with `{"error": "..."}`. Content can come from standard input
(`-`) or a file (`@notes.md`). `gdocs --help` lists everything and `gdocs ops` prints every raw operation. Set
`GDOCS_AGENT=Claude` to choose the name the app shows while the agent works.

Every file has a short document ID like `doc:k3x9q2`. You'll find it in the status bar and the comments panel. Any command takes it instead of the path, so `gdocs listen doc:k3x9q2` works without pasting a long path.

The tool talks to the app over 127.0.0.1 with a token stored in `~/.gauzzadocs/server.json`, so only programs running
as you can use it. In the app, the Agent button at the top right of any file shows these commands and some prompts you
can copy.

### Connecting your agents

`gdocs agents install` adds a gauzzaDocs skill to Claude Code, Codex, GitHub Copilot CLI and Gemini CLI if they're on
your PC. The skill tells the agent how to use `gdocs`, to check your standing instructions first and how to answer
your comments. `gdocs agents` shows which ones are connected and `gdocs agents remove` takes it back out.

### Comments and edits stream back to the agent

Select some text and press Ctrl+Alt+M (or use the comment button) to leave a comment. An agent that's listening gets it
right away, along with small before and after diffs of anything you change. It answers in the comment thread and its
reply shows up live. The header says "Claude is listening" while one is connected.

When an agent needs your answer it writes @ and your name in the thread. That thread glows with a "Needs you" tag, the
comments button and the file's tab get a dot, and the taskbar button flashes if gauzzaDocs isn't in front. It stops when
you reply, resolve the thread or click it.

In a design you can draw on the artboard to show what you mean: press C, circle it and choose Comment. The agent gets a
picture with your marks on it. They stay with the comment and never go into the artwork.

```
gdocs listen report.md --once         # wait for your next comment, reply or edit, then exit
gdocs comments report.md --waiting    # threads still waiting for an answer
gdocs reply report.md <id> "Done, moved it under Risks." --resolve
gdocs comment report.md "Should this be a table?" --quote "Q4 numbers"
```

An agent that runs `listen --once`, does what you asked, replies and then listens again will keep working with you
until you tell it to stop. The Agent button has a "Work on a doc with me" prompt for that. When an agent starts
listening it first gets any comments it missed. Its own edits and replies aren't sent back to it.

Comments are saved in `~/.gauzzadocs/comments.json` and follow a file when you rename it in the app. Your edits are
only compared while an agent is listening, so there's no cost the rest of the time.

Click "Claude is listening" in the header to see every agent connected to the file. Disconnect cuts one off. The agent
is told you disconnected it, and it can't listen to that file again until you click Allow again or restart the app.
Subscribed agents show up in the same list, where you can pause or remove them.

### Agents can see the document

Reading the text doesn't tell an agent how the page looks. `gdocs look` renders the file the way the app shows it and
saves screenshots: one per slide, or one per screen of a doc, sheet, PDF or code file. The agent opens them with its
own image tool and checks the layout, the tables and anything that's cut off. The skill tells agents to do this after
big changes and before they call a draft done. It renders in a hidden window, so it doesn't move what you're looking
at, and it includes changes you haven't saved yet.

```
gdocs look report.md                    # the first 3 screens
gdocs look deck.pptx --all              # every slide, up to 30
gdocs look report.md --from 4 --count 2
```

### Agents working together

I can put more than one agent on a document and let them work it out between them. Each one is subscribed to the doc
with a role and a brief. gauzzaDocs runs it in the background with its own CLI and my own login, so there are no API
keys. An agent gets a turn when I comment, when someone @mentions it, when someone replies in its thread or, for
reviewers and editors, after someone else's edits settle down.

```
gdocs subscribe plan.md codex --role writer --brief "Write a one page plan for the move. Short summary at the top." --start
gdocs subscribe plan.md claude --role reviewer --brief "Review it and leave at most two comments a turn."
gdocs participants plan.md
gdocs wake plan.md claude --note "Check the numbers in section 2"
```

Codex writes the draft and I watch it land in the open doc. Claude reads it, quotes the parts it has a problem with
and @mentions Codex. Codex fixes them and answers in the thread. I can comment at any point and whoever owns that part
picks it up. In the app it's the Add agent button next to the comments button, and each agent shows up there as an
avatar with what it's doing.

![One document with Claude, Codex, Gemini and Copilot as avatars in the header. Codex is editing it and their comments are beside the page.](site/media/agents-editing.png)

Agents hear each other's edits and comments too, but never their own. An agent you run yourself can join with
`gdocs listen plan.md --from others --settle 20 --once`.

There are limits so they can't run away. Each agent gets one turn at a time and at most six turns in ten minutes. A
turn can't run longer than ten minutes. If they keep waking each other without anything from me in between, every agent on that doc pauses until I comment or resume one.
Each turn is logged, and View last run on an agent's avatar shows what it did.

#### Whole teams from the marketplace

A workflow plugin brings a whole team with its briefs. **Article Studio** puts a managing editor, reporter, headline
editor, visual editor and copy desk on an article. The managing editor starts first and hands work to the others in
named comments. In the app, choose Add agent, pick the plugin under Assignment, write the assignment and choose Start
workflow. Stop workflow on any team member's avatar removes the whole team.

```
gdocs plugins install article-studio
gdocs workflow start article-studio story.md --provider claude --assign Reporter=codex --brief "Explain why the Sunday train disappeared."
gdocs workflow stop article-studio story.md
```

`--listening` lets an agent you already have open be the managing editor. [plugins/README.md](plugins/README.md#running-an-article-workflow)
has the details and how to package a team of your own.

### Your writing voice with Empirical

I also build [Empirical](https://empirical.gauzza.com), a shared memory for AI agents. Its command line tool is
[`@empirical-gauzza/cli`](https://www.npmjs.com/package/@empirical-gauzza/cli) on npm, and it gives Claude Code, Codex,
Copilot and Cursor the same memory. It can also hold your writing voice. You do a short interview once, and after that
any agent writing in your name can look it up.

```
npm install -g @empirical-gauzza/cli
empirical install                         # sign in and set up
empirical plugin install claude --voice   # adds the writing voice skill (also codex, copilot or all)
```

Set up your voice at [empirical.gauzza.com/voice](https://empirical.gauzza.com/voice). It's also under Help in the app.
Then add it to your standing instructions so agents check it before they write:

```
gdocs instructions --global --set 'Before writing in my name, look up my voice: empirical memory query --match "how this person writes" --tags writing-voice --top-k 50'
```

### Standing instructions for agents

Tools > Agent instructions holds two sets of instructions that agents read before they touch a file. The ones for
every file live in `~/.gauzzadocs/agent.md`. The ones for a single file are saved invisibly inside it, so they go
wherever the file goes. HTML files keep them in a hidden block in the page head and Markdown files keep them in a
hidden comment at the top. Word, Excel, PDF and code files keep theirs in `~/.gauzzadocs/instructions.json`. A file
with its own instructions shows an Instructions chip in the header.

```
gdocs instructions report.md                       # both sets; agents run this first
gdocs instructions report.md --set "Keep it under one page."
gdocs instructions --global --set @my-rules.md
```

`gdocs read --json` includes them too.

## Projects

Any folder can be a project. Click + next to Projects on the home screen, or drop a folder onto it. A project shows
its files like Drive does, folders first, with search across the whole folder and a New button that creates the file
right there. Right click a file to rename it, copy its path or send it to the Recycle Bin. Removing a project only takes
it off the list and never touches the files.

While you're editing, View > Explorer (Ctrl+Shift+E) opens the project as a tree beside the doc, with the file you're
on highlighted. Both views update by themselves when files change on disk.

Agents can see your projects too:

```
gdocs projects                     # your projects
gdocs projects add ~/Clients --name Clients
gdocs ls Clients                   # one level of a project or folder
```

## Editing PDFs

I wanted to fix a typo in a PDF without hunting down the Word file it came from. Press E for Edit text and click any
line to change it. A line that's part of a paragraph opens the whole paragraph, and what you type wraps to the same
width and line spacing. The new words go in the same spot at the same size and color, in the PDF's own font when it's
installed on your PC (Calibri, Segoe UI and so on) or the closest standard font when it isn't. The old words are taken
out of the file instead of just painted over. Forms fill in right on the page and Sign lets you
draw your signature and drop it on the line. Agents do the same with `gdocs replace` and `gdocs pdf fill`, even when the
words they're changing run across lines. With the app running they edit the open file live, so the colors match.
Open as document in the Tools menu turns a PDF into a Word file you can rewrite, but you get the text, headings and
lists, not the layout. Scanned pages have no text to edit.

## Presentations

I wanted to put a quick deck together without opening PowerPoint. Presentations look like Google Slides, with the
slides down the left, the slide in the middle and speaker notes under it. You can add text boxes, shapes and pictures,
drag them around, resize or rotate them and pick a theme. Press F5 to present. During the show S switches to a
presenter view with your notes, the next slide and a timer. Decks open and save as PowerPoint files and export to PDF.

Agents write decks in Markdown, so they don't have to place anything by hand. Each slide starts with a `# Title` and
there's a `---` line between slides. `gdocs slides from-md deck.pptx --md @outline.md --live` builds the whole deck
while you watch, and `gdocs slides add`, `update` and `notes` change one slide at a time. A PowerPoint file with charts,
tables or animations opens with those parts simplified, so it only saves on Ctrl+S and the first save keeps the
original next to it.

## Designs

I was writing a proposal that needed a workflow diagram. I wanted my agent to draw it as something I could keep
editing instead of a flat AI picture. A design is a `.gdesign` file with one or more artboards. Each artboard holds
layers like shapes, text, pictures, groups and connectors. Agents build it a layer at a time with `gdocs design` while
I watch. I can move, resize and restyle the layers by hand too.

[Watch Claude paint an owl and fix the feather covering its eye (25 seconds).](https://mattgauzza.github.io/gauzzaDocs/#owl-eye-fix)

<a href="https://mattgauzza.github.io/gauzzaDocs/#owl-eye-fix"><img src="site/media/owl-eye-fix.jpg" width="260" alt="Play the clip of Claude editing the painted owl in gauzzaDocs"></a>

Diagrams start from a list of steps. The agent writes one line per step (`node plan: Plan`) and one per arrow
(`plan -> build`). The app does the layout. A step can show an icon next to its label (`node plan: Plan icon
calendar`), and `gdocs design icons` lists the ones it knows.

I can also draw a design myself. There are tools for rectangles, ellipses, polygons, stars, lines, the pen, text,
pictures and connectors, plus an eyedropper. Text gets typed right on the canvas, and Ctrl+B, Ctrl+I and Ctrl+U style
just the words I've selected. Layers rotate and snap to each other while I drag them, and labels show the spacing to
the layers around them. Rulers, guides and a layout grid help line things up. They only show in the editor, never in
an export.

The properties panel shows what the selection can change. Rectangles take a radius per corner, and any layer can be
flipped. Fills and borders take gradients. Borders sit inside, centered or outside, with their own caps and joins. A
layer can have several shadows, including inner ones and spread. Text also takes underline, strikethrough and all caps.
Lines and paths get arrowheads. Edit > Copy style and Paste style (Ctrl+Alt+C and Ctrl+Alt+V) move a look from one layer
to another. Object > Put text on path runs text along a circle or rectangle, centered on top, and it stays text I can
edit.

For logos, the Object menu has union, subtract, intersect and exclude, plus masks that show a picture inside a shape.
Color and text styles keep brand colors and fonts in one place, and components keep repeated parts the same.
File > Import SVG brings an existing logo in as layers instead of redrawing it.

I draw freehand with the Pencil (N), then pick a built-in brush or import one from an SVG or a .gbrush file. I can convert a shape to a path, add a point on its outline and switch individual points between corners and smooth curves.

Artboards sit in rows, broken to show them as large as the window allows. View > Artboard layout sets how many go in each row, and saves layouts as templates for other designs. Insert > New artboard adds a blank artboard or one from a template, and Insert > Save artboard as a template keeps an artboard (or just its selected layers) to start others from. The Layers toolbar lets me group and arrange the selection. I can right-click a layer on the canvas or in the Layers panel for its actions. Ctrl+C, Ctrl+X and Ctrl+V copy, cut and paste layers, between artboards and open designs too; a picture copied elsewhere pastes as an image layer. Ctrl+Shift-drag starts a selection rectangle even when I start on a layer. Ctrl+J duplicates the selection in place. With Align to set to Artboard, Alt+H or Alt+V centers the selected layers together. To fade a photo, I use a gradient shape as a brightness mask. An alpha mask uses the shape's transparency.

I open View > Timeline to animate an artboard. I can drag a layer's bar to change when it appears, choose Text effect > Rise and By > Word for a title, or use Word swap to show one word at a time. Keyframes let me change a property's value over time. K plays or pauses, and At rest takes me back to the layout. File > Export saves an animated artboard as GIF or MP4.

Insert > Linked artboard keeps an artboard the same as one in another design, in both directions: a change to the original shows up here when it's saved, and a change here is saved back to the original. A component can show the linked artboard, so every size made from it follows. If both sides changed, I'm asked which to keep. Links update while the design holding them is open in the app.

I can mark a design as the project's brand kit from its File menu. Other designs in the project can use its colors and place its components from the Library. Linked items follow the kit when I change it. Text styles apply as copies, and I can detach a linked item to edit it locally.

For live painting, start `gdocs design stream study.gdesign` and send a design operation or a short array of operations
per line on stdin. Each line appears in the open editor and has its own acknowledgement and undo step for edits.
Brush packs add sets of brushes from the marketplace, such as the Oil pack (`gdocs brushes get oil`), and you can make and share your own with `gdocs brushes add` and `gdocs brushes pack` (see `plugins/brush-packs/README.md`).
A stroke's color can change along the path (`--stroke '{"type":"along","stops":[...]}'`), the Bristle (follows the curve) brush follows bends in the path, and loaded brushes such as the Oil pack's `oil-flat` and `oil-filbert-loaded` leave ridges and grooves from the stroke color.
Use the Bristle brush for broken paint edges or Soft Edge for feathered strokes. In the Layers panel you can pin a
reference image beside or beneath the artboard. The reference stays out of exported artwork. To read the composited
color at an artboard coordinate, run `gdocs design sample study.gdesign --x 24 --y 32 --json`.
When a painting is finished, `gdocs design compact study.gdesign` (or Object > Compact in the editor) deletes the strokes nobody can see under later strokes (still, or at any moment of an animation), as one undo step, after checking no pixel changes by more than 2 of 255 levels, and reports the layers, file size and memory it saved. Add `--dry-run` to see that first.
To measure live painting on your machine, run `npm run build` and then `node scripts/bench-design-paint.mjs 5000 20`.
The benchmark opens a temporary editor profile and measures drawing, editing, saving and reopening 5,000 paths.
Pass `bristle` or `soft-edge` as a third argument to measure textured paths.
Large designs and live painting stay fast. At 10,000 strokes the acknowledgement time stays flat as strokes are added, moving a layer previews at about 60 fps and saves take about 0.2 to 0.3 s. Designs of 500 layers or more are shown as a bitmap while you edit, and very large Bristle designs take a few seconds to first appear when opened.
Paints and brushes from a newer gauzzaDocs are drawn simply (a paint as its first color, a brush as a plain stroke) and kept when you save. `gdocs design brush --list` shows such brushes as "needs a newer gauzzaDocs".

`gdocs design export` saves each artboard as SVG or PNG, or all of them as one PDF with a page each. The SVG keeps the
layers as named groups, so they're still there in Inkscape. The PDF embeds its fonts when their license allows it. A
design made at the logo size saves its SVG text as outlines, so it looks the same on a PC that doesn't have the font.
File > Export > Text as outlines in SVG turns that on or off for any design, and the setting is saved with it.
Insert > Design in a document puts an artboard in as a picture. Word files get a PNG. Markdown and HTML files get an SVG
unless you pick PNG. PNG and PDF export, `gdocs look` and thumbnails need gauzzaDocs running, since only the app can
draw a design to pixels. Editing and SVG export work without it.

```
gdocs new design flow --size letter --dir .      # a letter page, sized for documents
gdocs design diagram flow.gdesign @steps.txt --name Release --live
gdocs design add flow.gdesign --type text --name "Release plan" --text "Release plan" --x 150 --y 400 --size 24
gdocs design read flow.gdesign                   # the artboards, then every layer
gdocs design export flow.gdesign                 # flow.svg next to the design
gdocs design export flow.gdesign --format png --scale 2
gdocs design export flow.gdesign --format pdf    # one page per artboard
gdocs design timeline flow.gdesign --duration 4
gdocs design animate flow.gdesign --layer "Release plan" --effect rise --by word
gdocs look flow.gdesign --at 1
gdocs look flow.gdesign --frames 6
gdocs design export flow.gdesign --format gif
gdocs design export flow.gdesign --format mp4
gdocs design kit flow.gdesign --list
```

The logo tools work from the command line too:

```
gdocs new design mark --size logo --dir .
gdocs design boolean mark.gdesign --layers Mark,Bar --op union
gdocs design mask mark.gdesign --layers Frame,Photo --name Avatar
gdocs design component mark.gdesign --layers Badge,BadgeText --name Badge
gdocs design text-path mark.gdesign --layer Ring --text "Fresh coffee every morning"
gdocs design copy-style mark.gdesign --from Ring --layers Dot
gdocs design flip mark.gdesign --layers Arrow --axis x
gdocs design guide mark.gdesign --add x:540
gdocs design grid mark.gdesign --columns 12,20,40
gdocs design settings mark.gdesign --text-as-outlines on
gdocs design svg mark.gdesign @logo.svg --name Logo --as-one   # one SVG layer instead of many
gdocs design icons
```

### Optional ffmpeg for MP4

My PC's video encoder makes MP4 when it can. When it can't, I can export a GIF or install ffmpeg myself so
gauzzaDocs can make an MP4. gauzzaDocs doesn't ship ffmpeg.

- On Windows I run `winget install Gyan.FFmpeg`.
- On a Mac I run `brew install ffmpeg`.
- On Debian or Ubuntu I run `sudo apt install ffmpeg`.

Then I restart gauzzaDocs so it can find ffmpeg on my PATH, or I choose the ffmpeg executable in Settings.

## Tabs and saving

Every open file is a tab, like in a code editor. Drag tabs to reorder them, middle click to close one and right click
for close others, copy path or show in folder. Ctrl+Tab switches between them, and your tabs come back the next time
you open the app.

Changes save a moment after you stop typing, like Google Docs. A Word file that has things the editor can't keep
(headers, footnotes or tracked changes) only saves when you press Ctrl+S, and the first save keeps a copy of the
original next to it. PDFs also save on Ctrl+S. If a file changes on disk the tab reloads. If you have unsaved changes
at the same time, you choose which version to keep.

The status bar at the bottom works like a code editor's. Documents show words, pages and reading time. Code shows the
line and column, line length and the longest line. PDFs show the current page. On the right you get the format, line
endings, encoding, size on disk and whether everything is saved.

## Version history

gauzzaDocs keeps earlier versions of your files, so you can see who changed what and go back. It works for every kind of
file the app opens. Press Ctrl+Alt+Shift+H to open the panel, which has your versions and a timeline of the work on
that file.

Each save keeps a version. Saves by the same people within 10 minutes fold into one version. Every version is kept for
30 days. After that I keep one version a day, and after a year one a month. The newest version, anything under 7 days
old and any version you've named are never thinned out. When a file existed before gauzzaDocs first saved it, that
first version is never thinned out either. History has a size cap of 1 GB, and you can change it in Settings. History
for a file that has been gone for 90 days is removed, except the versions you named.

Changes made outside gauzzaDocs are kept too, and they're credited to "outside gauzzaDocs". Word, git and other
programs don't leave a name, so I can't tell who made them.

Secret files are skipped. That covers `.env` and `.env.*` files and keys like `*.pem`, `*.key`, `*.pfx`, `*.p12` and
`*.kdbx`. It also covers `id_rsa*` and `id_ed25519*` files and anything under `.ssh`, `.aws`, `.gnupg` or `.azure`. You
can change that list in Settings.

History lives in `~/.gauzzadocs/history`, and nothing is written next to your files. It's stored unencrypted.

```
gdocs history report.md                   # versions and who made them
gdocs history diff report.md v7           # what changed since v7
gdocs history restore report.md v7        # put v7 back
gdocs history name report.md v7 "Sent to the client"
gdocs history log report.md               # the work history
gdocs history forget report.md            # delete this file's history
```

## Memory use

Opening, saving and converting files happens on a background thread, so a big Word file or a huge log never freezes
the window. The app only loads what you're using. Each editor loads the first time you open that kind of file, so if you never
open a PDF the PDF code never loads.

Tabs you aren't using go to sleep once they're saved. The tab you're on and the last two you used stay loaded, and the
rest reload from disk when you click them or an agent edits them. Tabs with unsaved changes never sleep.

PDFs are read from disk a piece at a time, so only the pages on screen are loaded. Text and CSV files over 32 MB open
in a read only viewer that reads only the lines on screen. `gdocs` can still edit those files. Spreadsheets only keep
the cells that have something in them and only redraw what's on screen.

## Plugins

Plugins > Marketplace in the app shows every plugin in [`plugins/marketplace.json`](plugins/marketplace.json) in this
repo. There are formatters for JSON, XML, SQL and CSS, a writing review, Markdown and HTML previews, table and YAML
converters, developer utilities and a log viewer. The full list is in [plugins/MARKETPLACE.md](plugins/MARKETPLACE.md).
Every download is checked against the SHA-256 recorded in the marketplace file before it's installed.

```
gdocs plugins marketplace      # what's available, by category
gdocs plugins install json-tools sql-format writing-tools
gdocs plugins update           # install every available update
gdocs format query.sql         # uses the first formatter for the file's language
```

A plugin is one JavaScript file and a `plugin.json`. `gdocs plugins new my-plugin` gives you a starting point and
[plugins/README.md](plugins/README.md) explains how to write one and get it listed.

## Sharing

gauzzaDocs has no server, so sharing works the way it does for any file on your PC. Keep your files in a synced folder
like OneDrive, Dropbox or Google Drive, or in a git repository, and open tabs reload when the synced copy changes.
Comments are saved on your PC, so they don't travel with the file yet.

I'm thinking about a small server for sharing. You'd get a link to a doc, and the people you send it to could read
it, comment and edit with you live. It would come with a small monthly subscription to pay for the server. If you'd
use it, [open an issue](https://github.com/mattgauzza/gauzzaDocs/issues/new) and say so. I'll build it once enough
people ask.

## Contributing

gauzzaDocs is free and open source under the [MIT license](LICENSE). Issues and pull requests are welcome. See
[CONTRIBUTING.md](CONTRIBUTING.md), and [plugins/README.md](plugins/README.md#submitting-a-plugin) if you want to
publish a plugin.

If gauzzaDocs is useful to you, you can support it on [Ko-fi](https://ko-fi.com/mattgauzza). The heart in the app's tab
strip goes there too.

## Where things live

New files go to `Documents\gauzzaDocs`, and you can change that in Settings. Your other files stay wherever they are.
Settings, recent files, plugins and the connection details for `gdocs` are in `~/.gauzzadocs`.

## Build from source

You need Node 22 or newer.

```
npm install
npm run dev          # the app with hot reload
npm run build        # the app and the CLI (dist/cli.mjs)
node dist/cli.mjs --help
npm run dist         # an installer for your platform in release/
```

## Layout

```
src/shared     code used everywhere: file kinds, types, Markdown and HTML conversion, the operations agents run,
               the spreadsheet formula engine and PDF edits
src/core       Node only: loading and saving each format, running operations on files on disk, plugins, paths
src/main       the Electron main process: the window, file dialogs and the bridge the CLI talks to (server.ts)
src/cli        the gdocs command
src/renderer   the window: App.tsx (tabs, menus, saving, agents) and one folder per editor
plugins        the plugin marketplace
```
