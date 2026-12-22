// Share the same leaf names between a directory and a Store ZIP. Leave
// room for a suffix, " — Web", the extension, and a second collision.
const banned=/[\\/:*?"<>|\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;
const device=/^(?:aux|con|prn|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/iu;
const encoder=new TextEncoder();
const graphemes=new Intl.Segmenter(undefined,{granularity:'grapheme'});

export function titleStem(input) {
  let value=input.normalize('NFC').replace(banned,'_').trim().replace(/^[. ]+|[. ]+$/g,'');
  if(device.test(value))value='_'+value;
  if(encoder.encode(value).length>210){
    let bytes=0,short='';
    for(const {segment} of graphemes.segment(value)) {
      bytes+=encoder.encode(segment).length;
      if(bytes>210)break;
      short+=segment;
    }
    value=short.replace(/[. ]+$/,'');
  }
  return value||'AirFrames';
}

export const nameKey=value=>value.normalize('NFC').toLowerCase();

// A name used for recovery must already be safe. Never silently redirect
// a manifest to a different file by sanitizing or truncating its leaf.
export function safeLeaf(name) {
  return typeof name==='string'&&name.length>0&&name.replace(banned,'_')===name&&
    !device.test(name)&&!/^\.|[. ]$/.test(name)&&encoder.encode(name).length<=255;
}

export function photoStem(photo) {
  const name=photo.displayName||photo.name;
  // A custom name may contain dots. Strip only a known media suffix.
  const stem=name.replace(/\.(?:jpe?g|arw|dng|cr[23]|nef|orf|raf|rw2|pef|srw|tiff?|png|webp|heic|avif|gif|bmp|mp4)$/i,'');
  return titleStem(stem);
}

export function uniqueNames(photos,format,existing) {
  const ext=format==='jpeg'?'jpg':format==='tiff'?'tif':format;
  const nextNumber=new Map();
  return photos.map(photo=>{
    const base=photoStem(photo);
    const key=nameKey(base);
    let name=base+'.'+ext,i=nextNumber.get(key)||2;
    while(existing.has(nameKey(name))) name=base+' ('+(i++)+').'+ext;
    nextNumber.set(key,i);
    existing.add(nameKey(name));
    return name;
  });
}
