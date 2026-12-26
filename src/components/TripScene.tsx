import { useEffect, useId, useRef, type ReactNode } from "react";
import type { Scene } from "../design/scenes";

const INK = "#14131a";
const SEA = "#1f3bff";
const DEEP = "#1229b8";
const HAZE = "#8fa0ff";

/** Ground that carries on to the left when the poster is wider than the drawing. */
const ground = (y: number, fill: string) => <path d={`M-1400 ${y}h1382v${340 - y}h-1382z`} fill={fill} />;

/** Back to front. Nearer layers move further as the page scrolls. */
function layers(scene: Scene, wave: string): Array<[depth: number, art: ReactNode]> {
  switch (scene) {
    case "beach": return [
      [6, <circle cx="322" cy="190" r="50" fill="#fff" />],
      [12, <path d="M-420 262c70-32 130-40 210-34s150 14 210-2c40-30 74-42 104-30 26-34 56-34 82 4 40 20 86 2 128 26 44-20 74-14 106 0h40v36z" fill={HAZE} />],
      [22, <>
        <path d="M150 262c6-20 8-84 44-104 30-16 56 14 66 60 6 26 12 34 22 44z" fill={SEA} />
        <path d="M222 154c22 12 32 38 38 64 6 26 12 34 22 44h-46c4-40 0-76-14-108z" fill={DEEP} />
        <path d="M60 262c4-26 26-44 58-42 28 2 40 22 50 42z" fill={DEEP} />
        <path d="M205 155 118 220" stroke={INK} strokeWidth="1.6" />
        <rect x="150" y="190" width="18" height="12" rx="3" fill="#fff" stroke={INK} strokeWidth="1.6" transform="rotate(-6 159 196)" />
        <path d="M-1400 256h1860v40h-1860z" fill="#5fc4ff" />
      </>],
      [38, <>
        <defs>
          <pattern id={wave} width="84" height="34" patternUnits="userSpaceOnUse">
            <path d="M-42 17C-28 33-14 33 0 17S28 1 42 17 70 33 84 17 112 1 126 17" fill="none" stroke={INK} strokeWidth="11" />
          </pattern>
        </defs>
        {["#fff", `url(#${wave})`].map((fill) => <path key={fill} d="M-1400 288h1380c80-14 160 8 240-4s150-10 240 0v90h-1860z" fill={fill} />)}
      </>],
    ];
    case "peaks": return [
      [6, <circle cx="106" cy="168" r="44" fill="#fff" />],
      [12, <path d="M-20 300 70 190l46 48 74-104 82 106 40-40 128 100v60H-20z" fill={HAZE} />],
      [22, <>
        <path d="M80 320 232 138l150 182z" fill={SEA} />
        <path d="M232 138 382 320H258l-40-88z" fill={DEEP} />
        <path d="m232 138 34 41-20 2-12 16-14-18-20 2z" fill="#fff" />
      </>],
      [38, <>
        {ground(292, "#0a6b5c")}
        <path d="M-20 292c70-30 140-22 220-8s150 6 240-14v70H-20z" fill="#0a6b5c" />
        {[[44, 1], [78, 0.8], [338, 1.1], [376, 0.85]].map(([x, size]) => (
          <path key={x} d="m0-62 20 30H10l16 26H4v14h-8V-6h-22l16-26h-10z" fill={INK} transform={`translate(${x} 296) scale(${size})`} />
        ))}
      </>],
    ];
    case "snow": return [
      [6, <circle cx="336" cy="158" r="28" fill="#fff" />],
      [12, <path d="M-20 178c60-34 110 22 176-6s98-44 150-14 92 8 134-10v34c-44 18-90 40-136 14s-92-12-148 12-118-24-176 8z" fill="#86e0ce" />],
      [22, <>
        <path d="M-60 322 64 196l52 50 78-92 92 104 44-38 130 102z" fill={SEA} />
        <path d="m64 196 52 50-22 20-20-12-20 16-22-10zM194 154l50 56-28-4-18 22-20-20-28 4z" fill="#fff" />
      </>],
      [38, <>
        {ground(290, "#fff")}
        <path d="M-20 290c80-26 150-8 230-2s150-8 230-18v70H-20z" fill="#fff" />
        <path d="M262 300v-34l32-24 32 24v34z" fill="#ff5a3c" />
        <path d="m252 270 42-34 42 34" fill="none" stroke={INK} strokeWidth="9" strokeLinejoin="round" />
        <path d="M286 300v-20h16v20z" fill={INK} />
        {[[52, 1.1], [92, 0.8], [382, 1]].map(([x, size]) => <path key={x} d="m0-62 20 30H10l16 26H4v14h-8V-6h-22l16-26h-10z" fill="#0a6b5c" transform={`translate(${x} 300) scale(${size})`} />)}
      </>],
    ];
    case "desert": return [
      [6, <circle cx="120" cy="206" r="38" fill="#fff" />],
      [12, <path d="M-440 330v-46c150-40 260-40 420-20 90-40 170-34 250-6s140 6 230-10v82z" fill="#ff8a4c" />],
      [22, <>
        <path d="m150 306 96-126 96 126z" fill="#ffd98a" />
        <path d="m246 180 96 126h-72z" fill={DEEP} />
        <path d="m318 306 52-68 52 68z" fill="#ffd98a" />
        <path d="m370 238 52 68h-38z" fill={DEEP} />
      </>],
      [38, <>
        {ground(296, "#ffe9b8")}
        <path d="M-20 296c70-28 130-22 210-4s150 8 250-16v64H-20z" fill="#ffe9b8" />
        {[[64, 1], [388, 0.8]].map(([x, size]) => <path key={x} d="M-5 8v-62a5 5 0 0 1 10 0v30h9v-14a5 5 0 0 1 10 0v24H5V8zM-5-14h-19v-22a5 5 0 0 1 10 0v12h9z" fill="#0a6b5c" transform={`translate(${x} 298) scale(${size})`} />)}
      </>],
    ];
    case "oldtown": return [
      [6, <circle cx="80" cy="190" r="30" fill="#ffc917" />],
      [12, <path d="M-440 330v-60h420v-28h50v-20h46v30h54v-44h12v-30l14-20 14 20v30h12v50h60v-36h48v24h60v-34h50v28h60v90z" fill="#fff" />],
      [22, <>
        <path d="M262 330V206h40v124z" fill={SEA} />
        <path d="m256 206 26-46 26 46z" fill={DEEP} />
        <path d="M282 160v-12" stroke={INK} strokeWidth="4" />
        <circle cx="282" cy="228" r="11" fill="#fff" stroke={INK} strokeWidth="3" />
        <path d="M282 221v7h5" fill="none" stroke={INK} strokeWidth="2.4" />
        {[[4, "#ff5a3c"], [66, "#3bb9a2"], [128, "#ffc917"], [190, "#ff5a3c"], [324, "#3bb9a2"], [386, "#ffc917"]].map(([x, fill]) => (
          <g key={x} transform={`translate(${x} 0)`}>
            <path d="M0 330v-84h56v84z" fill={String(fill)} />
            <path d="m-5 248 33-30 33 30z" fill={INK} />
            <path d="M12 262h12v16H12zM33 262h12v16H33z" fill="#fff" />
          </g>
        ))}
      </>],
      [38, <>
        {ground(300, SEA)}
        <path d="M-20 300h460v40H-20z" fill={SEA} />
        <path d="M-1380 314h1810" stroke="#fff" strokeWidth="5" strokeDasharray="26 34" strokeLinecap="round" />
      </>],
    ];
    case "city": return [
      [6, <circle cx="318" cy="150" r="42" fill="#ffc917" />],
      [12, <path d="M-20 330V214h54v-34h44v52h36v-74h40v60h52v-42h38v70h46v-56h50v36h42v-22h58v126z" fill="#fff" />],
      [22, <>
        <path d="M8 330V226h62v104zM96 330V190h50v140zM176 330V232h72v98zM330 330V206h62v124z" fill={SEA} />
        <path d="M268 330V160l22-30 22 30v170zM146 330V206h20v124zM392 330V222h20v108z" fill={DEEP} />
        {[[22, 242], [44, 242], [22, 264], [44, 264], [108, 206], [126, 206], [108, 228], [126, 228], [190, 248], [212, 248], [282, 176], [282, 200], [344, 222], [366, 222], [344, 244]].map(([x, y]) => (
          <rect key={`${x}-${y}`} x={x} y={y} width="11" height="13" fill="#ffc917" />
        ))}
      </>],
      [38, <>
        <path d="M-1400 296h1860v50h-1860z" fill={INK} />
        <path d="M-1390 314h1850" stroke="#ffc917" strokeWidth="5" strokeDasharray="40 30" />
      </>],
    ];
    case "home": return [
      [6, <circle cx="92" cy="156" r="40" fill="#fff" />],
      [12, <path d="M-440 330c130-66 290-96 420-80 60-46 128-50 196-14 84-54 176-44 284 4v90z" fill="#3bb9a2" />],
      [22, <>
        <path d="M196 330V206l74-58 74 58v124z" fill="#fff" />
        <path d="m270 148 74 58v124h-54z" fill="#dfe3ff" />
        <path d="m178 214 92-74 92 74" fill="none" stroke={INK} strokeWidth="12" strokeLinejoin="round" />
        <path d="M222 222h30v32h-30zM300 222h26v32h-26zM246 330v-54h34v54z" fill={SEA} />
      </>],
      [38, <>
        {ground(300, "#0a6b5c")}
        <path d="M-20 300c90-18 160-10 240-4s150 2 220-8v60H-20z" fill="#0a6b5c" />
        <path d="M24 306v-40m-12 12h132m-12-12v40m-36-40v40m-36-40v40" stroke="#ffc917" strokeWidth="8" strokeLinecap="round" />
      </>],
    ];
  }
}

/** Layered paper, moved only by `transform`. Nothing moves when the phone asks for less motion. */
export function TripScene({ scene }: { scene: Scene }) {
  const ref = useRef<HTMLDivElement>(null);
  const wave = `wave${useId().replace(/\W/g, "")}`;

  useEffect(() => {
    const element = ref.current;
    if (!element || typeof matchMedia !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const move = () => {
      frame = 0;
      element.style.setProperty("--scroll", String(Math.min(1.6, window.scrollY / 200)));
    };
    const queue = () => { frame ||= requestAnimationFrame(move); };
    window.addEventListener("scroll", queue, { passive: true });
    return () => { window.removeEventListener("scroll", queue); cancelAnimationFrame(frame); };
  }, []);

  return (
    <div className="scene" ref={ref} aria-hidden="true">
      {layers(scene, wave).map(([depth, art]) => (
        <svg key={depth} viewBox="0 0 420 330" preserveAspectRatio="xMidYMax slice" style={{ "--depth": depth } as React.CSSProperties}>{art}</svg>
      ))}
    </div>
  );
}
