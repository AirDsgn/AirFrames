// One visible region, immutable GPU results, no CPU copies. Cache keys
// include the source object (full resolution or proxy) and the exact crop,
// resolution and viewport used to generate the scene-linear lattice.
export class PreviewStages {
  constructor(gpu,limit=80*1024**2) {
    this.gpu=gpu;
    this.limit=limit;
    this.items=new Map();
    this.bytes=0;
    this.hits={};
  }
  begin(source,region) {
    if(this.source!==source||this.region!==region){
      this.clear();
      this.source=source;
      this.region=region;
    }
    return this;
  }
  get(stage,key='') {
    const item=this.items.get(stage);
    if(!item)return null;
    if(item.key!==key) {
      this.drop(stage);
      return null;
    }
    this.items.delete(stage);
    this.items.set(stage,item);
    this.hits[stage]=(this.hits[stage]||0)+1;
    return this.gpu.retain(item.texture);
  }
  keep(stage,texture,key='') {
    if(texture.size>this.limit)return texture;
    this.drop(stage);
    while(this.bytes+texture.size>this.limit)this.drop(this.items.keys().next().value);
    this.items.set(stage,{texture:this.gpu.retain(texture),key});
    this.bytes+=texture.size;
    return texture;
  }
  drop(stage) {
    const item=this.items.get(stage);
    if(!item)return;
    this.items.delete(stage);
    this.bytes-=item.texture.size;
    this.gpu.release(item.texture);
  }
  clear() {
    for(const stage of this.items.keys())this.drop(stage);
    this.region=this.source=null;
  }
  stats(){
    return {stageBytes:this.bytes,stageLimit:this.limit,stageHits:{...this.hits}};
  }
}
