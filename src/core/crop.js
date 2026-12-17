// An open crop is a transaction, separate from the saved photo, its
// thumbnail and global history. All moves in a gesture undo as one step.
const same=(a,b)=>Object.keys(a).every(k=>a[k]===b[k]);
export class CropDraft {
  constructor(photo){
    this.id=photo.id;
    this.initial=this.value={...photo.state.crop};
    this.past=[];
    this.future=[];
    this.start=null;
  }
  get changed(){return !same(this.initial,this.value);}
  set(next,final=true){
    this.start??=this.value;
    this.value={...next};
    if(final)this.finish();
  }
  finish(){
    if(this.start&&!same(this.start,this.value)){
      this.past.push(this.start);
      if(this.past.length>80)this.past.shift();
      this.future.length=0;
    }
    this.start=null;
  }
  step(redo=false){
    this.finish();
    const from=redo?this.future:this.past,to=redo?this.past:this.future;
    if(!from.length)return false;
    to.push(this.value);
    this.value=from.pop();
    return true;
  }
}
