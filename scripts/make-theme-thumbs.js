// Builds the stills of each src/assets/backgrounds/<name>.webm. Run it again after adding or
// replacing a video:
//   thumbs/<name>.webp   small, one frame: the theme cards in Settings and the Marketplace
//   posters/<name>.webp  full size, the first frame: shown instead of the video with Animated
//                        Background off (ThemeManager), which then loads no video at all
//   npx electron scripts/make-theme-thumbs.js [seconds=1]
'use strict';
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow } = require('electron');

const DIR = path.join(__dirname, '..', 'src', 'assets', 'backgrounds');
const OUT = path.join(DIR, 'thumbs');
const POSTERS = path.join(DIR, 'posters');
const WIDTH = 480;
const AT = Number(process.argv.find((a, i) => i > 1 && /^\d+(\.\d+)?$/.test(a)) || 1);

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
    await win.loadURL('about:blank');
    for (const dir of [OUT, POSTERS]) fs.mkdirSync(dir, { recursive: true });
    const videos = fs.readdirSync(DIR).filter(f => /\.(webm|mp4)$/i.test(f));
    for (const file of videos) {
        const b64 = fs.readFileSync(path.join(DIR, file)).toString('base64');
        const type = /\.mp4$/i.test(file) ? 'video/mp4' : 'video/webm';
        // A blob URL keeps the frame same-origin, so the canvas is not tainted.
        const result = await win.webContents.executeJavaScript(`(async () => {
            const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
            const video = document.createElement('video');
            video.muted = true;
            video.src = URL.createObjectURL(new Blob([bytes], { type: ${JSON.stringify(type)} }));
            await new Promise((ok, fail) => { video.onloadedmetadata = ok; video.onerror = () => fail(new Error('decode')); });
            const frame = async (time, width, quality) => {
                video.currentTime = time;
                await new Promise(ok => { video.onseeked = ok; });
                const canvas = document.createElement('canvas');
                canvas.width = width;
                canvas.height = Math.round(width * video.videoHeight / video.videoWidth);
                const ctx = canvas.getContext('2d');
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                return canvas.toDataURL('image/webp', quality);
            };
            return {
                thumb: await frame(Math.min(${AT}, video.duration / 2 || 0), ${WIDTH}, 0.8),
                poster: await frame(0, video.videoWidth, 0.9),
                w: video.videoWidth, h: video.videoHeight, d: video.duration
            };
        })()`);
        const name = file.replace(/\.(webm|mp4)$/i, '.webp');
        const sizes = [[OUT, result.thumb], [POSTERS, result.poster]].map(([dir, url]) => {
            const data = Buffer.from(url.split(',')[1], 'base64');
            fs.writeFileSync(path.join(dir, name), data);
            return `${(data.length / 1024).toFixed(1)} KB`;
        });
        console.log(`${name}  ${result.w}x${result.h}  ${result.d.toFixed(1)}s  ${sizes.join(', ')}`);
    }
    app.quit();
}).catch(err => { console.error(err); app.exit(1); });
