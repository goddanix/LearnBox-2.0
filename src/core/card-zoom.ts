/**
 * Zoom into a picture of a card in the review (Learnbox 2.0, 2026-11)
 *
 * The card sits in a sandboxed iframe that runs no deck script. A card with a picture (a Bildcloze with its covers laid over the clean
 * figure, or a Bildverdeckung) gets ONE more fixed script of ours — allowed by a nonce like the MCQ script, so script tags inside deck
 * content stay dead — that moves the picture box inside its field:
 *  - `.lh-zoom` is the field (clips what leaves it), `.lh-zoom-box` the box that is scaled and moved. The grey covers and the red mark are
 *    children of that box (percent boxes over the picture), so they scale and move with it and stay exactly on their spot;
 *  - fully zoomed out IS today's view (nothing moves, nothing is clipped); at most 4× (like the plan and graph overlays); the box never
 *    leaves the field: where it is bigger than the field it fills it, where it is smaller it stays centred;
 *  - the mouse wheel and a trackpad pinch zoom at the pointer, dragging moves, a double click resets; small buttons (+, −, Reset) in the
 *    corner do the same. The buttons are made by the script, so a page without script (the Cards preview) shows none;
 *  - the script reports the view (zoom and offset as shares of the field) to the page, which keeps it for the card's other side: the
 *    answer opens on the same section. The next card starts zoomed out.
 * The grey fields keep their line width while zoomed (CSS `--lh-z`).
 */

/** The biggest zoom. */
export const ZOOM_MAX = 4;

/** A view of a picture: the zoom and the offset of its box as shares of the field's width and height. */
export interface ZoomView {
	z: number;
	fx: number;
	fy: number;
}

/** A view from an untrusted message (or attribute): only finite numbers with a zoom between 1 and the maximum. */
export function cleanZoomView(raw: unknown): ZoomView | null {
	if (typeof raw !== "object" || raw === null) return null;
	const { z, fx, fy } = raw as Record<string, unknown>;
	if (typeof z !== "number" || typeof fx !== "number" || typeof fy !== "number") return null;
	if (![z, fx, fy].every(Number.isFinite)) return null;
	if (z < 1 || z > ZOOM_MAX || Math.abs(fx) > ZOOM_MAX || Math.abs(fy) > ZOOM_MAX) return null;
	return { z, fx, fy };
}

const round = (n: number): number => Math.round(n * 10_000) / 10_000;

/** The attribute value the script restores a view from: "z,fx,fy". */
export function zoomViewAttr(view: ZoomView): string {
	return `${round(view.z)},${round(view.fx)},${round(view.fy)}`;
}

/** True when the face has a picture field the script can zoom. */
export function hasZoomField(html: string): boolean {
	return /class="lh-zoom[\s"]/.test(html);
}

/** The picture field: a clipped frame around the box that is scaled and moved. */
export function zoomField(inner: string): string {
	return `<div class="lh-zoom"><div class="lh-zoom-box">${inner}</div></div>`;
}

export const ZOOM_CSS = `
.lh-zoom { position:relative; overflow:hidden; }
.lh-zoom-box { transform-origin:0 0; display:flex; flex-direction:column; }
.bcsv-imgwrap.lh-zoom-box { display:inline-block; }
html[data-lh-view] .lh-zoom-box { visibility:hidden; }
html[data-lh-view].lh-ready .lh-zoom-box { visibility:visible; }
.lh-zoom[data-zoomed] { cursor:grab; }
.lh-zoom[data-dragging] { cursor:grabbing; }
.lh-zoom[data-live] { user-select:none; -webkit-user-select:none; touch-action:none; }
.lh-zoom[data-live] img { -webkit-user-drag:none; }
.lh-zoom-ui { position:absolute; right:6px; bottom:6px; display:flex; gap:4px; z-index:5; line-height:1; }
.lh-zoom-ui button { box-sizing:border-box; min-width:26px; height:26px; padding:0 7px; border:1px solid var(--rule); border-radius:6px; background:var(--bg); color:var(--fg); font:600 13px/1 -apple-system,"Helvetica Neue",Arial,sans-serif; opacity:.78; cursor:pointer; }
.lh-zoom-ui button:hover:not(:disabled) { opacity:1; border-color:var(--accent); }
.lh-zoom-ui button:disabled { opacity:.3; cursor:default; }
`;

/**
 * The one script a picture face may run (allowed by nonce). Geometry, all in the field's own coordinates: `bx,by,bw,bh` is the box at zoom 1
 * (layout values, which a transform does not change), `tx,ty` its offset, `z` the zoom. A box bigger than the field fills it (the offset
 * is clamped so no gap shows), a smaller one stays centred where it is. `parent.postMessage` is the only thing it reaches outside.
 */
export const ZOOM_SCRIPT = [
	"(function(){",
	'var field=document.querySelector(".lh-zoom");',
	'var box=field&&field.querySelector(".lh-zoom-box");',
	"if(!box)return;",
	"var MAX=" + ZOOM_MAX + ",z=1,tx=0,ty=0,drag=null,queued=false;",
	"var raf=window.requestAnimationFrame||function(f){setTimeout(f,0);};",
	"function geo(){return{vw:field.clientWidth,vh:field.clientHeight,bx:box.offsetLeft,by:box.offsetTop,bw:box.offsetWidth,bh:box.offsetHeight};}",
	"function place(left,size,view,base,bsize){var l=size<=view?base+(bsize-size)/2:Math.min(0,Math.max(view-size,left));return l-base;}",
	"var ui=document.createElement('div');ui.className='lh-zoom-ui';",
	"function stop(e){e.stopPropagation();}",
	"function button(label,title,fn){var b=document.createElement('button');b.type='button';b.textContent=label;b.title=title;b.setAttribute('aria-label',title);",
	"b.addEventListener('click',function(e){e.stopPropagation();fn();});b.addEventListener('dblclick',stop);b.addEventListener('pointerdown',stop);ui.appendChild(b);return b;}",
	"var bIn=button('+','Zoom in',function(){zoomBy(1.4);});",
	"var bOut=button('\\u2212','Zoom out',function(){zoomBy(1/1.4);});",
	"var bReset=button('Reset','Reset zoom',reset);",
	"field.appendChild(ui);field.setAttribute('data-live','');",
	"function report(){if(queued)return;queued=true;raf(function(){queued=false;var g=geo();",
	"parent.postMessage({lhZoom:{z:z,fx:g.vw?tx/g.vw:0,fy:g.vh?ty/g.vh:0}},'*');});}",
	"function apply(){var g=geo();if(!g.bw||!g.bh)return;",
	"tx=place(g.bx+tx,g.bw*z,g.vw,g.bx,g.bw);ty=place(g.by+ty,g.bh*z,g.vh,g.by,g.bh);",
	"box.style.transform=z===1?'':'translate('+tx+'px,'+ty+'px) scale('+z+')';",
	"field.style.setProperty('--lh-z',String(z));",
	"if(z>1)field.setAttribute('data-zoomed','');else field.removeAttribute('data-zoomed');",
	"bIn.disabled=z>=MAX;bOut.disabled=z<=1;bReset.disabled=z<=1;}",
	"function zoomTo(nz,px,py){nz=Math.min(MAX,Math.max(1,nz));if(nz===z)return;var g=geo();var k=nz/z;",
	"var left=px-(px-(g.bx+tx))*k,top=py-(py-(g.by+ty))*k;z=nz;tx=left-g.bx;ty=top-g.by;apply();report();}",
	"function zoomBy(f){zoomTo(z*f,field.clientWidth/2,field.clientHeight/2);}",
	"function reset(){z=1;tx=0;ty=0;apply();report();}",
	"field.addEventListener('wheel',function(e){e.preventDefault();var r=field.getBoundingClientRect();",
	"var d=Math.max(-300,Math.min(300,e.deltaMode===1?e.deltaY*16:e.deltaY));",
	"zoomTo(z*Math.exp(-d*(e.ctrlKey?0.01:0.0015)),e.clientX-r.left-field.clientLeft,e.clientY-r.top-field.clientTop);},{passive:false});",
	"field.addEventListener('pointerdown',function(e){if(e.button!==0||z<=1)return;drag={x:e.clientX,y:e.clientY,tx:tx,ty:ty};",
	"field.setAttribute('data-dragging','');if(field.setPointerCapture){try{field.setPointerCapture(e.pointerId);}catch(x){}}});",
	"field.addEventListener('pointermove',function(e){if(!drag)return;tx=drag.tx+(e.clientX-drag.x);ty=drag.ty+(e.clientY-drag.y);apply();report();});",
	"function release(){if(!drag)return;drag=null;field.removeAttribute('data-dragging');}",
	"field.addEventListener('pointerup',release);field.addEventListener('pointercancel',release);",
	"field.addEventListener('dragstart',function(e){e.preventDefault();});",
	"field.addEventListener('dblclick',function(){if(z>1)reset();});",
	"function start(){var v=(document.documentElement.getAttribute('data-lh-view')||'').split(',').map(Number);",
	"if(v.length===3&&v.every(isFinite)&&v[0]>1&&v[0]<=MAX){var g=geo();z=v[0];tx=v[1]*g.vw;ty=v[2]*g.vh;}",
	"apply();document.documentElement.classList.add('lh-ready');}",
	"if(document.readyState==='complete')start();else window.addEventListener('load',start);",
	"window.addEventListener('resize',apply);",
	"})();",
].join("");
