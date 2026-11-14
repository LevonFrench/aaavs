AAAVS 0.1.0 — Windows x64

Requirements
- Windows 10 or newer and Microsoft Edge with WebGPU support.
- Node.js 20.3 or newer, unless this folder includes runtime\node.exe.
- A writable NTFS folder. Extract the ZIP fully before running it. If Windows blocks the downloaded ZIP, right-click it, choose Properties, select Unblock, then extract it.

Run
- Double-click START-AAAVS.bat to open the Player using Edge's D3D11 backend.
- Run START-AAAVS.bat studio to open the Studio instead.
- The launcher does not build or install dependencies. It starts the local server and checks that /api/aaavs/music identifies as AAAVS before opening the app.

Your data
- The local collection is stored in avs presets\ and may be replaced when you install a new version. Back it up before changing versions.
- Ratings, setups and local settings are stored under avs presets\.aaavs-private\.
- Added music folders are recorded in music-folders.json beside this README. Your music files stay where they are.
- Private show packs are not included. Configure them locally when starting the server; the public release uses procedural stand-ins.

Upgrade
1. Extract the new release to a new folder.
2. Copy avs presets\.aaavs-private\ and music-folders.json from the previous folder into the new one.
3. Keep the old folder until you have confirmed the new version works.

Uninstall
Close the server and browser window, then delete the extracted release folder. Delete the AAAVS Edge profile at %LOCALAPPDATA%\AAAVS\edge only if you also want to remove its browser settings and local site data.

Privacy
AAAVS serves its local files on loopback. Track metadata or lyrics are sent to external services only when you use their optional online features. Music stays on your computer. No private show artwork or game rips are included.

License and credits
AAAVS is distributed under the MIT License in LICENSE. Third-party notices, AVS preset attribution, Command Center credits and font licenses are in THIRD-PARTY-NOTICES.md, THIRD-PARTY-NERV.txt, THIRD-PARTY-AVS-TRANSITIONS.txt and show-assets\fonts\LICENSES.txt. The REMASTERED presets are each credited to their original author in docs\REMASTER-CREDITS.md. The Player's Credits panel lists the bundled AVS preset authors, the REMASTERED credits and software notices.
