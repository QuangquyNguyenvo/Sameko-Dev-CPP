/**
 * Sameko Dev C++ IDE - renderer: the Neovide-style cursor trail drawn over the editor.
 *
 * One of the plain <script> files in src/renderer/app/ sharing one global scope (see CODEBASE.md).
 * createEditor() in core.js calls enableNeovideCursorTrail() for each editor it makes; this file
 * loads right after core.js and nothing here runs at load time.
 */

/**
 * Neovide-like elastic damped spring cursor trail. A canvas draws a polygon between the four
 * corners of the editor cursor; each corner follows on a damped spring. The trail is created
 * once; each editor's cursor moves wake the animation, which stops again when the cursor settles.
 */
let _cursorTrail = null;
function enableNeovideCursorTrail(editor) {
    if (!_cursorTrail) _cursorTrail = createCursorTrail();
    editor.onDidChangeCursorPosition(_cursorTrail.cursorMoved);
    editor.onDidScrollChange(_cursorTrail.viewMoved);
    editor.onDidLayoutChange(_cursorTrail.viewMoved);
    // Learn where the cursor is on focus, so the first jump after it (Vim's :w prompt, another
    // panel) has a trail instead of starting there.
    editor.onDidFocusEditorText(_cursorTrail.viewMoved);
}

function createCursorTrail() {
    // The canvas sits inside the focused editor's .overflow-guard, so the editor clips it and
    // Monaco's widgets (find 35, parameter hints 39, suggest 40) and the app's dialogs stay above.
    const canvas = document.createElement('canvas');
    canvas.id = 'sameko-cursor-canvas';
    Object.assign(canvas.style, {
        pointerEvents: 'none',
        position: 'absolute',
        top: '0',
        left: '0',
        zIndex: '30'
    });
    const context = canvas.getContext('2d');
    // Seconds the slowest (trailing) corner takes to catch up with the cursor.
    const TRAIL_LENGTH = 0.1;
    let canvasWidth = 0;
    let canvasHeight = 0;
    let canvasRatio = 0;

    // Moves the canvas into `guard` and sizes its backing store at device pixels, so the trail
    // is not blurry on scaled displays.
    function fitCanvas(guard) {
        if (canvas.parentNode !== guard) guard.appendChild(canvas);
        const ratio = window.devicePixelRatio || 1;
        const width = guard.clientWidth;
        const height = guard.clientHeight;
        if (width === canvasWidth && height === canvasHeight && ratio === canvasRatio) return;
        canvasWidth = width;
        canvasHeight = height;
        canvasRatio = ratio;
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        canvas.style.width = width + 'px';
        canvas.style.height = height + 'px';
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
    }

    class DampedSpring {
        constructor(animationLength) {
            this.position = 0;
            this.velocity = 0;
            this.animationLength = animationLength;
        }

        /**
         * Update the spring simulation over delta time.
         * @param {number} deltaTime - Time step in seconds.
         * @returns {boolean} True if the spring is still active.
         */
        update(deltaTime) {
            if (this.animationLength <= deltaTime || Math.abs(this.position) < 0.001) {
                this.reset();
                return false;
            }
            const omega = 4.0 / this.animationLength;
            const currentPosition = this.position;
            const initialSlope = this.position * omega + this.velocity;
            const decayFactor = Math.exp(-omega * deltaTime);

            this.position = (currentPosition + initialSlope * deltaTime) * decayFactor;
            this.velocity = decayFactor * (
                -currentPosition * omega - initialSlope * deltaTime * omega + initialSlope
            );
            return Math.abs(this.position) >= 0.01;
        }

        reset() {
            this.position = 0;
            this.velocity = 0;
        }
    }

    const relativeCornerPositions = [
        { x: -0.5, y: -0.5 },
        { x: 0.5, y: -0.5 },
        { x: 0.5, y: 0.5 },
        { x: -0.5, y: 0.5 }
    ];

    class CursorCorner {
        constructor(relativePosition) {
            this.relativePosition = relativePosition;
            this.currentPosition = { x: 0, y: 0 };
            this.previousDestination = { x: -1e5, y: -1e5 };
            this.springX = new DampedSpring(TRAIL_LENGTH);
            this.springY = new DampedSpring(TRAIL_LENGTH);
        }

        getDestination(centerX, centerY, width, height) {
            return {
                x: centerX + this.relativePosition.x * width,
                y: centerY + this.relativePosition.y * height
            };
        }

        jump(centerX, centerY, width, height, rank) {
            const destination = this.getDestination(centerX, centerY, width, height);
            const jumpVelocityX = (destination.x - this.previousDestination.x) / (width || 1);
            const jumpVelocityY = (destination.y - this.previousDestination.y) / (height || 1);
            const travelLength = Math.hypot(jumpVelocityX, jumpVelocityY);
            const travelDirection = travelLength
                ? { x: jumpVelocityX / travelLength, y: jumpVelocityY / travelLength }
                : { x: 0, y: 0 };

            const cornerLength = Math.hypot(this.relativePosition.x, this.relativePosition.y);
            const cornerDirection = {
                x: this.relativePosition.x / cornerLength,
                y: this.relativePosition.y / cornerLength
            };
            const alignment = travelDirection.x * cornerDirection.x + travelDirection.y * cornerDirection.y;

            // Leading corners move faster than trailing corners.
            const trailFactors = [1.0, 0.9, 0.5, 0.3];
            let animationDuration = TRAIL_LENGTH * (trailFactors[rank] || 1);

            // Snap leading edges immediately to maintain structural stability.
            if (alignment > 0.5) animationDuration = 0.02;

            this.springX.animationLength = animationDuration;
            this.springY.animationLength = animationDuration;

            if (animationDuration > TRAIL_LENGTH * 0.6) {
                this.springX.reset();
                this.springY.reset();
            }
        }

        update(centerX, centerY, width, height, deltaTime) {
            const destination = this.getDestination(centerX, centerY, width, height);
            if (destination.x !== this.previousDestination.x || destination.y !== this.previousDestination.y) {
                this.springX.position = destination.x - this.currentPosition.x;
                this.springY.position = destination.y - this.currentPosition.y;
                this.previousDestination = { ...destination };
            }
            this.springX.update(deltaTime);
            this.springY.update(deltaTime);
            this.currentPosition.x = destination.x - this.springX.position;
            this.currentPosition.y = destination.y - this.springY.position;

            return Math.abs(this.springX.position) > 0.5 || Math.abs(this.springY.position) > 0.5;
        }
    }

    const corners = relativeCornerPositions.map(
        relativePosition => new CursorCorner(relativePosition)
    );
    let lastTime = 0;
    let previousCenterX = null;
    let previousCenterY = null;
    let hiddenCursor = null;   // the Monaco cursor hidden while the trail draws over it
    let running = false;
    // The pending frame of the loop: stop() cancels it, so a stop from outside the loop (a
    // scroll, viewMoved) ends it at once and a later wake() never runs two loops side by side.
    let frameId = 0;
    let idleFrames = 0;
    let lastCursorMove = -Infinity;

    // Monaco moves its cursor element in its own animation frame, which can run after ours, so
    // the loop stays alive for a few frames after the last movement before it stops.
    const IDLE_FRAMES_BEFORE_STOP = 4;
    // A scroll this soon after a cursor move is the editor revealing the cursor (Ctrl+End,
    // typing past the bottom): part of that move, so it keeps its trail.
    const REVEAL_WINDOW_MS = 100;

    function showHiddenCursor() {
        if (hiddenCursor) hiddenCursor.style.opacity = '';
        hiddenCursor = null;
    }

    function clearTrail(resetPosition = false) {
        if (canvas.style.opacity !== '0') {
            context.clearRect(0, 0, canvasWidth, canvasHeight);
        }
        canvas.style.opacity = '0';
        showHiddenCursor();
        corners.forEach(corner => {
            corner.springX.reset();
            corner.springY.reset();
        });
        if (resetPosition) {
            previousCenterX = null;
            previousCenterY = null;
        }
    }

    function stop(resetPosition) {
        clearTrail(resetPosition);
        running = false;
        cancelAnimationFrame(frameId);
    }

    function trailDisabled() {
        return App.settings?.appearance?.cursorTrail === false || !!App.settings?.appearance?.reduceMotion;
    }

    function cursorMoved() {
        lastCursorMove = performance.now();
        // Monaco draws the moved cursor in its next frame, so the element still shows where the
        // cursor was: if the trail lost track of it (blur, Vim's : prompt), start from there.
        if (previousCenterX === null && !trailDisabled()) {
            const cursor = findPrimaryCursor();
            if (cursor) seedAt(cursor.getBoundingClientRect());
        }
        wake();
    }

    // Not filtered on visibility: Monaco's "blink" style (Vim's insert mode) hides the cursor
    // with visibility: hidden every other half second, and it still has its place.
    function findPrimaryCursor() {
        for (const cursor of document.querySelectorAll('.monaco-editor.focused .cursors-layer .cursor')) {
            const style = getComputedStyle(cursor);
            if (style.display !== 'none' && !style.transform.includes('-10000px')) return cursor;
        }
        return null;
    }

    function seedAt(rect) {
        const centerX = rect.left + rect.width / 2;
        const centerY = rect.top + rect.height / 2;
        corners.forEach(corner => {
            const destination = corner.getDestination(centerX, centerY, rect.width, rect.height);
            corner.currentPosition = destination;
            corner.previousDestination = destination;
            corner.springX.reset();
            corner.springY.reset();
        });
        previousCenterX = centerX;
        previousCenterY = centerY;
    }

    // Scrolling or resizing moves the cursor on screen but not in the text: there is no trail to
    // draw, so the loop stops (it read the layout every frame of a scroll, #87) and the next cursor
    // move starts again from where the cursor is then (cursorMoved).
    function viewMoved() {
        if (performance.now() - lastCursorMove < REVEAL_WINDOW_MS) return;
        if (running) stop(true);
        else {
            previousCenterX = null;
            previousCenterY = null;
        }
    }

    // Starts the loop on editor activity; it stops itself once the cursor settles, so an idle
    // editor costs no per-frame layout reads.
    function wake() {
        idleFrames = 0;
        if (running || trailDisabled()) return;
        running = true;
        lastTime = performance.now();
        frameId = requestAnimationFrame(animate);
    }

    function animate() {
        if (trailDisabled()) {
            stop(true);
            return;
        }

        const currentTime = performance.now();
        const deltaTime = Math.min((currentTime - lastTime) / 1000, 1 / 30);
        lastTime = currentTime;

        const primaryCursor = findPrimaryCursor();
        const cursorRect = primaryCursor && primaryCursor.getBoundingClientRect();
        const guard = primaryCursor && primaryCursor.closest('.overflow-guard');
        if (!cursorRect || !guard || cursorRect.width === 0 || cursorRect.height === 0) {
            stop(true);
            return;
        }
        if (hiddenCursor && hiddenCursor !== primaryCursor) showHiddenCursor();
        fitCanvas(guard);
        const guardRect = guard.getBoundingClientRect();

        const centerX = cursorRect.left + cursorRect.width / 2;
        const centerY = cursorRect.top + cursorRect.height / 2;

        // Seed corner state after a reset; otherwise, rank corners by movement direction.
        if (previousCenterX === null) {
            seedAt(cursorRect);
        } else if (centerX !== previousCenterX || centerY !== previousCenterY) {
            const ranks = corners.map((corner, index) => {
                const destination = corner.getDestination(
                    centerX,
                    centerY,
                    cursorRect.width,
                    cursorRect.height
                );
                const velocityX = destination.x - corner.previousDestination.x;
                const velocityY = destination.y - corner.previousDestination.y;
                const velocityLength = Math.hypot(velocityX, velocityY);
                const direction = velocityLength
                    ? { x: velocityX / velocityLength, y: velocityY / velocityLength }
                    : { x: 0, y: 0 };
                const cornerLength = Math.hypot(
                    corner.relativePosition.x,
                    corner.relativePosition.y
                );
                const alignment = direction.x * (corner.relativePosition.x / cornerLength)
                    + direction.y * (corner.relativePosition.y / cornerLength);
                return { index, alignment };
            })
                .sort((a, b) => a.alignment - b.alignment)
                .map((item, cornerRank) => ({ index: item.index, rank: cornerRank }))
                .reduce((accumulator, current) => {
                    accumulator[current.index] = current.rank;
                    return accumulator;
                }, []);

            corners.forEach((corner, index) => {
                corner.jump(
                    centerX,
                    centerY,
                    cursorRect.width,
                    cursorRect.height,
                    ranks[index]
                );
            });
        }
        previousCenterX = centerX;
        previousCenterY = centerY;

        let isMoving = false;
        corners.forEach(corner => {
            if (
                corner.update(
                    centerX,
                    centerY,
                    cursorRect.width,
                    cursorRect.height,
                    deltaTime
                )
            ) {
                isMoving = true;
            }
        });

        if (isMoving) {
            idleFrames = 0;
            // Corners are in viewport coordinates; the canvas starts at the guard's corner.
            context.clearRect(0, 0, canvasWidth, canvasHeight);
            context.beginPath();
            context.moveTo(
                corners[0].currentPosition.x - guardRect.left,
                corners[0].currentPosition.y - guardRect.top
            );
            for (let cornerIndex = 1; cornerIndex < 4; cornerIndex++) {
                context.lineTo(
                    corners[cornerIndex].currentPosition.x - guardRect.left,
                    corners[cornerIndex].currentPosition.y - guardRect.top
                );
            }
            context.closePath();

            context.fillStyle = getComputedStyle(primaryCursor).backgroundColor || '#eb6b9d';
            context.fill();

            canvas.style.opacity = '1';
            primaryCursor.style.opacity = '0';
            hiddenCursor = primaryCursor;
        } else {
            canvas.style.opacity = '0';
            showHiddenCursor();
            if (++idleFrames >= IDLE_FRAMES_BEFORE_STOP) {
                running = false;
                return;
            }
        }
        frameId = requestAnimationFrame(animate);
    }

    return { cursorMoved, viewMoved };
}
