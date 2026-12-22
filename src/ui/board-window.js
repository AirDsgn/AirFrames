// At overview scales a 50k-shot catalog can be denser than the display.
// Keep one small atlas on the world plane. Hit testing remains in photo space,
// and the selected and hovered photograph can still use the full renderer.
import {tileWidth,tileHeight} from '../engine/contact-sheet.js';

const limit=180,bin=1024;
const intersects=(p,b)=>p.x+374>b.x&&p.x<b.r&&p.y+310>b.y&&p.y<b.b;
export class BoardWindow {
  constructor(board){this.board=board;this.reset();}
  reset(){
    this.layer?.remove();this.layer=null;this.cells=null;this.area=null;
    this.cache=null;this.dirty=true;this.large=false;this.painted=0;
    this.changes=new Set();
  }
  invalidate(layout=false){
    this.dirty=true;this.changes.clear();
    if(layout)this.cells=null;
    if(this.large)this.board.draw();
  }
  // Progress does not move a card or change the active filters. Only the
  // finished thumbnail and its new aspect ratio affect an existing atlas.
  indexed(photo){
    if(this.dirty||!this.large||!this.area||!this.layer||this.layer.hidden||
       !intersects(photo,this.area)||!this.board.matches(photo))return;
    this.changes.add(photo);
    if(this.changes.size>64)this.invalidate();
    else this.board.draw();
  }
  get enabled(){return this.board.app.photos.length>limit;}
  entries(bounds){
    const photos=this.board.app.photos;
    const left=Math.floor((bounds.x-374)/bin),right=Math.floor(bounds.r/bin);
    const top=Math.floor((bounds.y-310)/bin),bottom=Math.floor(bounds.b/bin);
    if((right-left+1)*(bottom-top+1)>700||photos.length<1200)return photos;
    if(!this.cells){
      this.cells=new Map();
      for(const p of photos){
        const key=Math.floor(p.x/bin)+','+Math.floor(p.y/bin);
        if(!this.cells.has(key))this.cells.set(key,[]);
        this.cells.get(key).push(p);
      }
    }
    const list=[];
    for(let x=left;x<=right;x++)for(let y=top;y<=bottom;y++){
      const entries=this.cells.get(x+','+y);
      if(entries)for(const item of entries)list.push(item);
    }
    return list.sort((a,b)=>a.order-b.order);
  }
  hit(e){
    if(!this.large)return;
    const b=this.board,v=b.view,r=b.root.getBoundingClientRect();
    const x=(e.clientX-r.left-v.x)/v.z,y=(e.clientY-r.top-v.y)/v.z;
    const source=this.entries({x,y,r:x,b:y});
    for(let i=source.length-1;i>=0;i--){
      const p=source[i];
      if(p.x>x||p.x+374<x||p.y>y||p.y+310<y||!b.matches(p))continue;
      const d=b.dimensions(p);
      if(p.x+d.w>=x&&p.y+d.h>=y)return b.nodes.get(p.id)||b.add(p,true);
    }
  }
  refresh(x,y,z){
    const board=this.board,{app}=board;
    if(!this.enabled){
      if(this.large){
        this.reset();
        for(const p of app.photos)if(!board.nodes.has(p.id))board.add(p,true);
      }
      return;
    }
    this.large=true;
    if(app.page!=='board')return;
    const w=board.root.clientWidth,h=board.root.clientHeight;
    if(!w||!h)return;
    const previous=this.area;
    if(!this.dirty&&previous&&-x/z>=previous.x&&-y/z>=previous.y&&
        (w-x)/z<=previous.r&&(h-y)/z<=previous.b&&z>=previous.z*.8&&z<=previous.z*1.2){
      for(const p of this.changes)this.repaint(p);
      this.changes.clear();
      return;
    }
    this.changes.clear();
    const extra=124;
    const bounds={x:(-x-extra)/z,y:(-y-extra)/z,r:(w-x+extra)/z,b:(h-y+extra)/z,z};
    const list=[];
    for(const p of this.entries(bounds))if(intersects(p,bounds)&&board.matches(p))list.push(p);
    const dense=list.length>limit;
    const keep=new Set();
    if(dense){
      if(app.activeId)keep.add(app.activeId);
      if(app.pendingFocus)keep.add(app.pendingFocus.id);
      // Projected card size is now small. Render a raster of the visible
      // thumbnails rather than building and decoding thousands of <img>s.
      this.paint(list,bounds,w+extra*2,h+extra*2);
    }else{
      if(this.layer)this.layer.hidden=true;
      for(const p of list)keep.add(p.id);
    }
    for(const [id,node] of board.nodes)if(!keep.has(id)&&!node.contains(document.activeElement)){
      board.remove(id,false);
      if(id===app.activeId){app.invalidate();app.trimPreview();}
    }
    for(const id of keep){
      const photo=app.byId(id);
      if(photo&&!board.nodes.has(id)){
        const node=board.add(photo,true);
        node.classList.toggle('primary-selection',id===app.activeId);
      }
    }
    this.area=bounds;this.dirty=false;
  }
  paint(list,area,w,h){
    if(!this.layer){
      this.layer=document.createElement('canvas');
      this.layer.className='board-atlas';this.layer.setAttribute('aria-hidden','true');
      this.board.paper.after(this.layer);
    }
    const layer=this.layer;
    layer.hidden=false;
    const ratio=Math.min(1,2400/Math.max(w,h));
    const width=Math.ceil(w*ratio),height=Math.ceil(h*ratio),z=area.z*ratio;
    if(layer.width!==width||layer.height!==height){
      layer.width=width;layer.height=height;this.cache=null;
    }
    layer.style.cssText='left:'+area.x+'px;top:'+area.y+'px;width:'+width/z+'px;height:'+height/z+'px';
    const ctx=layer.getContext('2d');
    this.cache??=ctx.createImageData(width,height);
    this.scale=z;
    this.paintRect(list,area,0,0,width,height);
    this.painted=list.length;
  }
  repaint(photo){
    const {area,scale:z}=this,{width,height}=this.cache;
    // Clear the maximum possible footprint, including the pending thumbnail
    // and any frame whose final aspect ratio is narrower. Round outwards.
    const left=Math.max(0,Math.floor((photo.x-area.x)*z)-1);
    const top=Math.max(0,Math.floor((photo.y-area.y)*z)-1);
    const right=Math.min(width,Math.ceil((photo.x+374-area.x)*z)+2);
    const bottom=Math.min(height,Math.ceil((photo.y+253-area.y)*z)+2);
    if(right<=left||bottom<=top)return;
    // Cards may overlap after manual placement or pixel rounding at a
    // distant zoom. Include adjacent outlines and preserve import order.
    const bounds={x:area.x+(left-4)/z,y:area.y+(top-4)/z,
      r:area.x+(right+4)/z,b:area.y+(bottom+4)/z};
    const list=this.entries(bounds).filter(p=>intersects(p,area)&&intersects(p,bounds)&&this.board.matches(p));
    this.paintRect(list,area,left,top,right,bottom);
  }
  paintRect(list,area,left,top,right,bottom){
    const b=this.board,ctx=this.layer.getContext('2d'),z=this.scale;
    const {width,height}=this.cache;
    const full=left===0&&top===0&&right===width&&bottom===height;
    const pixels=new Uint32Array(this.cache.data.buffer);
    if(full)pixels.fill(0);
    else for(let y=top;y<bottom;y++)pixels.fill(0,y*width+left,y*width+right);
    const selected=[];
    for(const p of list){
      const d=b.dimensions(p);
      const x=Math.round((p.x-area.x)*z),y=Math.round((p.y-area.y)*z);
      const tw=Math.max(1,Math.round(d.w*z)),th=Math.max(1,Math.round(d.image*z));
      const x0=Math.max(left,x),x1=Math.min(right,x+tw),y0=Math.max(top,y),y1=Math.min(bottom,y+th);
      if(b.app.selection.has(p.id)&&x<width&&y<height&&x+tw>0&&y+th>0)selected.push([x,y,tw,th]);
      if(x0>=x1||y0>=y1)continue;
      const sample=p.tile?.length===tileWidth*tileHeight?p.tile:null;
      for(let v=y0;v<y1;v++){
        const line=width*v;
        if(!sample){pixels.fill(p.pending?0xff2a2a2a:0xff494949,line+x0,line+x1);continue;}
        const ty=Math.floor((v-y)*tileHeight/th)*tileWidth;
        for(let u=x0;u<x1;u++)pixels[line+u]=sample[ty+Math.floor((u-x)*tileWidth/tw)];
      }
    }
    ctx.putImageData(this.cache,0,0,left,top,right-left,bottom-top);
    if(!selected.length)return;
    ctx.save();
    if(!full){ctx.beginPath();ctx.rect(left,top,right-left,bottom-top);ctx.clip();}
    ctx.strokeStyle='#9bccf0';ctx.lineWidth=1.5;
    for(const [x,y,w,h] of selected)ctx.strokeRect(x,y,w,h);
    ctx.restore();
  }
}
