# USLS Secure Exam Browser

A locked-down exam window for **Canvas quizzes**. Students enter an exam code, the quiz opens full screen, and they cannot
leave it. Every attempt to leave is blocked, counted and reported live to the teacher's dashboard
(the *Secure Exam Browser* panel of the USLS Exam Integrity Monitor). After 3 attempts (teacher-set) the exam is locked until the
teacher unlocks it.

## What it enforces
| Control | How |
|---|---|
| Stays on the exam | Full-screen kiosk, always on top; window cannot be minimised, moved or closed; it takes focus back if the student clicks away |
| Only the quiz site | Navigation, pop-ups and redirects to other websites are blocked (Canvas, plus Google/Microsoft sign-in) |
| No copying | Copy, cut, paste, right-click menu, drag-and-drop, print, save, view-source, developer tools are blocked (switchable per exam) |
| No screenshots / recording | Window is excluded from screen capture (Windows 10 2004+ and macOS) |
| Banned programs | Checks program names every 15 s: remote-control (TeamViewer, AnyDesk, RustDesk), chat (Discord, Zoom, Skype, Telegram, WhatsApp), OBS, AI apps (ChatGPT, Claude, Copilot) |
| One screen | Refuses to start with a second screen; reports a screen being connected during the exam |
| Strikes | Leaving the window, blocked navigation, blocked shortcuts, banned program, new screen: each counts. At the limit the exam is covered by a lock screen; the Canvas timer keeps running |
| Unlock | Teacher presses **Unlock** on the dashboard, or the student types the teacher PIN |
| Live reporting | Heartbeat every 4 s. A student whose program is killed or whose network drops shows as **offline** |
| Finish | When Canvas shows the submitted page, the program reports "submitted" and lets the student close it |

## Signing in to Canvas (v1.1)
Students sign in inside the Secure Exam Browser. During sign-in only:
* any web page is allowed (school single sign-on such as Google, Microsoft or the school's own), sign-in pop-ups open in the same window,
  nothing counts as a violation, and copy/paste works (for passwords and codes);
* the teacher sees every sign-in page visited and when sign-in finished;
* sign-in ends as soon as the student reaches Canvas (or after 10 minutes), and the browser then loads the quiz and the lock starts.
Each exam uses a fresh in-memory session, so a shared computer never keeps the previous student's login. The browser also stops announcing
itself as "Electron", because Google and Microsoft refuse sign-in from browsers that do.
Teacher options: **Extra sign-in sites** (e.g. `usls.edu.ph`, kept allowed for the whole exam in case Canvas asks for sign-in again) and **Strict sign-in**
(only listed sites, even during sign-in). If Google still refuses ("This browser or app may not be secure"), have students use the Canvas email/password
form or Microsoft sign-in, or ask IT to allow it.

## What it cannot do (be honest with students and staff)
* It cannot block Ctrl+Alt+Del, the Windows/Command key combinations, or hardware-level tricks (Task Manager can end the program;
  the teacher then sees the student go **offline**).
* It cannot see a phone, a second computer, a camera feed, or someone sitting next to the student. Use a proctor for that.
* Virtual machines and hardware capture cards are not detected.
* It records only event types (e.g. "left window", "blocked shortcut") and **program names**. It does not record the screen, camera, keystrokes or files.
  Tell students this in advance (Data Privacy Act of 2012).

For the strictest control, combine it with Windows *Assigned Access* / kiosk mode or a managed lab image.

## Teacher workflow
1. Install and open the **USLS Exam Integrity Monitor** (teacher program). In its *Secure Exam Browser* panel:
   paste the Canvas quiz address, choose an unlock PIN, press **Create exam code**.
2. Read the code (e.g. `192.168.1.20/482913`) to students. Computers must be on the same network as the teacher's computer
   (school Wi-Fi with "client isolation" will block this; use wired/lab network or ask IT). Allow the Windows firewall prompt once (port 8766).
3. Students open **USLS Secure Exam Browser**, enter the code, their name and ID, accept the rules, and sign in to Canvas inside it.
4. Watch the panel. Press **Unlock** next to a locked student after talking to them. Export the log CSV afterwards.

## Install
* **Windows:** run `USLS-Secure-Exam-Browser-Setup.exe` (per-user, no administrator rights). If the installer arrives as
  `.part0/.part1/.part2`, put them in one folder and run `JOIN.bat` first. SmartScreen: *More info* then *Run anyway*.
* **Linux (Ubuntu/Debian):** `sudo apt install ./usls-secure-exam-browser_1.2.0_amd64.deb`, then open *USLS Secure Exam Browser* from the applications menu (Xorg session recommended; the lock is weaker on Wayland).
* **macOS:** unzip the Apple silicon or Intel zip and run *Install on this Mac.command* (Control-click, Open the first time). To rebuild: build on a Mac with `./build_mac.sh` (or the GitHub workflow). Open the DMG, drag to Applications; first time Control-click, Open.

## Build from source
Needs Node.js 20+. `npm install`, `npm start` to try it, `npm run dist:win` / `npm run dist:mac` for installers.
`.github/workflows/build.yml` builds both on GitHub (Actions tab, *Run workflow*).
`npm test` runs the end-to-end test (needs the teacher program's `launcher.js` from the `exam-monitor-src` folder).

## Files
`main.js` (all locking logic) · `ui/` (start, lock and finished screens) · `test/run.js` (end-to-end test) · `exam-monitor-src/` (teacher program: dashboard + hub).
