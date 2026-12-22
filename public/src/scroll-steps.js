// A document that is moved step by step: by the wheel, by two fingers while a pen is held, by the middle mouse button.

const placeOf=node=>({left:node.scrollLeft,top:node.scrollTop});
const go=(node,to,behavior='instant')=>node.scrollTo({left:to.left,top:to.top,behavior});

// Safari on an iPhone (iOS 26.4) goes twice the distance that scrollBy is given, in a frame as in a box. Going to a place is exact
// everywhere. It also keeps whole pixels only: what is left over is added to the next step, or a slow finger would not move anything.
const wanted=new WeakMap();
function step(node,left,top){
  const last=wanted.get(node),x=(last?.x===node.scrollLeft?last.left:node.scrollLeft)+left,y=(last?.y===node.scrollTop?last.top:node.scrollTop)+top;
  go(node,{left:x,top:y});
  const nowX=node.scrollLeft,nowY=node.scrollTop;
  wanted.set(node,{x:nowX,y:nowY,left:Math.abs(x-nowX)<1?x:nowX,top:Math.abs(y-nowY)<1?y:nowY});
}

// Slides that come to rest one by one (scroll-snap-type). Left alone, the browser takes every single step to a slide: back to the
// one it came from with scrollTo, on to the next with scrollBy, thirty slides in one sweep over a trackpad. So such a box does not
// snap while it is moved, and when the movement is over it glides on to the next slide. A box that comes to rest where there is no
// slide ahead, as at a footer after the last one, stays there and keeps the attribute until it is moved again.
export const UNSNAPPED='data-librememo-unsnapped',UNSNAPPED_STYLE='['+UNSNAPPED+']{scroll-snap-type:none!important}';
// A trackpad sends a step every 8 to 16 ms, less often at the end of a sweep. Someone turning a wheel notch by notch is slower.
const PAUSE=120;
// Pixels. One slow notch of a wheel is 4 on a Mac.
const STIR=3;
const moves=new WeakMap(),held=new Set();
const snapType=(node,holder)=>node.ownerDocument?.defaultView?.getComputedStyle(holder).scrollSnapType||'none';

function loosen(node){
  let move=moves.get(node);
  if(!move){
    const doc=node.ownerDocument,holder=doc?.scrollingElement===node?doc.documentElement:node;if(snapType(node,holder)==='none')return null;
    move={holder,from:null,to:null,between:false,timer:0};moves.set(node,move);
  }
  move.holder.toggleAttribute(UNSNAPPED,true);return move;
}
function snapAgain(node){
  const move=moves.get(node);clearTimeout(move.timer);moves.delete(node);move.holder.removeAttribute(UNSNAPPED);
}
/** Move a box, or the document in its `scrollingElement`. While `hold` is set it is in someone's fingers, until letGo(). */
export function moveBy(node,left,top,hold=false){
  const move=loosen(node);
  if(move){
    if(move.to&&!hold){
      if(Math.hypot(left,top)<STIR)return; // the last of the sweep that has just ended
      go(node,move.to); // the next notch counts from the slide that this one leads to
    }
    clearTimeout(move.timer);move.to=null;move.from||=placeOf(node);
    if(hold)held.add(node);else move.timer=setTimeout(()=>comeToRest(node),PAUSE);
  }
  step(node,left,top);
}
/** The fingers are lifted. */
export function letGo(){const nodes=[...held];held.clear();for(const node of nodes)comeToRest(node,true);}

function comeToRest(node,hold=false){
  const move=moves.get(node);if(!move?.from)return;
  clearTimeout(move.timer);
  const {holder,from,between}=move,at=placeOf(node),to={...at},places=[];
  // Only the browser knows where the slides are: going there says where it would come to rest.
  holder.removeAttribute(UNSNAPPED);const strict=snapType(node,holder).includes('mandatory');
  for(const [side,scroll,size] of [['left','scrollLeft','clientWidth'],['top','scrollTop','clientHeight']])if(at[side]!==from[side]){
    const place=restingPlace(target=>{go(node,{...at,[side]:target});return node[scroll];},{at:at[side],moved:at[side]-from[side],size:node[size],strict,between,hold});
    places.push(place);to[side]=place??at[side];
  }
  holder.setAttribute(UNSNAPPED,'');go(node,at);
  const slide=places.length?!places.includes(null):!between;move.from=null;move.between=!slide;
  if(Math.abs(to.left-at.left)<=1.5&&Math.abs(to.top-at.top)<=1.5){if(slide){go(node,to);snapAgain(node);}return;}
  move.to=to;go(node,to,node.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'instant':'smooth');
  const end=Date.now()+900,look=()=>{
    if(Date.now()<end&&(Math.abs(node.scrollLeft-to.left)>=1||Math.abs(node.scrollTop-to.top)>=1))move.timer=setTimeout(look,40);
    else if(slide)snapAgain(node);else move.to=null;
  };
  look();
}
/** Where a movement ends on one axis, or null: stay here, although no slide is. `snap(target)` goes there with snapping on and
 * says where the browser came to rest. */
function restingPlace(snap,{at,moved,size,strict,between,hold}){
  const way=Math.abs(moved)<(hold?size/10:STIR)?0:Math.sign(moved),target=at+(way||1),first=snap(target);
  // A slide further than this has something between that is on no slide. That should be readable too.
  const ahead=place=>(place-at)*way>1.5&&(place-at)*way<=size*1.5;
  if(Math.abs(first-target)<.5)return strict?at:null; // within a slide taller than the window, or none is near
  if(ahead(first)||Math.abs(first-at)<=1.5)return first;
  if(!way)return between?null:first;
  if(strict)for(let part=1;part<=15;part++){const next=snap(at+way*size*part/10);if(ahead(next))return next;}
  return null;
}
