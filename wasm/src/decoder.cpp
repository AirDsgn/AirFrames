// AirFrames high-depth input. All allocations belong to a single decoder worker.
#include <emscripten.h>
// The pinned LibRaw headers expose the lossless scan methods to this reader.
#define LIBRAW_LIBRARY_BUILD
#include <libraw/libraw.h>
#include "file_stream.hpp"
#include "dng_plane.hpp"
#include <lcms2.h>
#include <png.h>
#include <tiffio.h>
#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <string>
#include <vector>

namespace {
using Pixel = std::array<uint16_t, 4>;
// The default public decode still returns interleaved RGBA16. The worker
// can ask for a compact single plane, or for a small *index only* image.
enum DecodeFlags { Half = 1, CompactDNG = 2, BoardPreview = 4, DeferBayer = 8 };
std::unique_ptr<FrameReader> raw;
std::vector<Pixel> rgb;
std::vector<std::array<float,4>> reduced;
std::string strings[7];
float meta[49]{};
sensor::Mosaic mosaic;
std::vector<float> labTables;
std::vector<Pixel> sampleRGB;
constexpr size_t pixelLimit = 120000000;
bool valid(uint32_t w, uint32_t h) {
    return w && h && w <= 65535 && h <= 65535 && size_t(w) <= pixelLimit / h;
}
uint16_t *fail(std::string why) {
    strings[0] = std::move(why);
    return nullptr;
}

void describeCamera(LibRaw &reader) {
    auto &d=reader.imgdata;
    const auto &s=d.sizes;
    const auto &c=d.color;
    strings[1] = d.idata.make;
    strings[2] = d.idata.model;
    strings[3] = *d.lens.Lens ? d.lens.Lens : d.lens.makernotes.Lens;
    strings[4] = LibRaw::version();
    if (const char *loader = reader.unpack_function_name())
        strings[6] = loader;
    meta[2] = c.raw_bps;
    // dcraw bit flags (horizontal, vertical, transpose) to EXIF orientation.
    static constexpr int to_exif[] = {1,2,4,3,5,8,6,7};
    meta[3] = s.flip >= 0 && s.flip < 8 ? to_exif[s.flip] : 1;
    meta[4] = d.other.iso_speed;
    meta[5] = d.other.shutter;
    meta[6] = d.other.aperture;
    meta[7] = d.other.focal_len;
    meta[8] = c.maximum;
    meta[9] = c.black ? c.black : c.cblack[1];
    meta[10] = s.raw_width;
    meta[11] = s.raw_height;
    for (int i=0; i<3; ++i) meta[24+i] = c.cam_mul[i];
    for (int i=0; i<3; ++i) for (int j=0; j<3; ++j) meta[27+i*3+j] = c.cam_xyz[i][j];
}

struct FrameBounds { unsigned left, top, width, height; };
FrameBounds activeFrame(const libraw_image_sizes_t &s,const libraw_raw_inset_crop_t &crop,int dx,int dy,bool half) {
    unsigned left = 0, top = 0, w = s.width, h = s.height;
    unsigned factor = half ? 2 : 1;
    if (crop.cwidth && crop.cheight && dx >= 0 && dy >= 0 &&
        unsigned(dx) + crop.cwidth <= w*factor && unsigned(dy) + crop.cheight <= h*factor) {
        left = unsigned(dx)/factor;
        top = unsigned(dy)/factor;
        w = crop.cwidth/factor;
        h = crop.cheight/factor;
    }
    return {left,top,w,h};
}

// Only the embedded thumbnail may be unpacked during linked indexing. Camera
// geometry is calculated from the RAW header, independently of that thumbnail.
uint8_t *indexPreview(int size) {
    FrameStream input(size);
    LibRaw reader;
    if (reader.open_datastream(&input)!=LIBRAW_SUCCESS || !input.valid()) return nullptr;
    auto &d=reader.imgdata;
    const auto &s=d.sizes;
    const auto &crop=s.raw_inset_crops[0];
    const auto [left,top,w,h]=activeFrame(s,crop,int(crop.cleft)-s.left_margin,int(crop.ctop)-s.top_margin,false);
    if (!valid(w,h)) return nullptr;
    int best=-1,bestScore=-1;
    for (int i=0;i<d.thumbs_list.thumbcount && i<LIBRAW_THUMBNAIL_MAXCOUNT;++i) {
        const auto &t=d.thumbs_list.thumblist[i];
        if (t.tformat!=LIBRAW_INTERNAL_THUMBNAIL_JPEG && t.tformat!=LIBRAW_INTERNAL_THUMBNAIL_PPM) continue;
        const int edge=std::max(t.twidth,t.theight);
        if (!t.twidth || !t.theight || edge>4096 || t.twidth*t.theight>9*1024*1024 ||
            !t.tlength || t.tlength>3*1024*1024 ||
            t.toffset<0 || t.toffset>INT64(size)-t.tlength) continue;
        // Some CR2 files describe a raw RGB strip as a JPEG thumbnail.
        // Decoding it as JPEG would discard the other, valid previews.
        if (t.tformat==LIBRAW_INTERNAL_THUMBNAIL_JPEG && t.tlength==3u*t.twidth*t.theight) continue;
        // Prefer a small card preview over decoding an extra 26 MP JPEG.
        const int score=edge>=320 && edge<=2048 ? 5000-std::abs(edge-480) : edge>2048 ? 1 : edge;
        if (score>bestScore) { best=i; bestScore=score; }
    }
    if (best<0) return nullptr;
    describeCamera(reader);
    meta[0]=w; meta[1]=h;
    meta[36]=left; meta[37]=top; meta[38]=s.left_margin; meta[39]=s.top_margin;
    meta[40]=d.idata.colors;
    if (reader.unpack_thumb_ex(best)!=LIBRAW_SUCCESS || !input.valid()) return nullptr;
    const auto &t=d.thumbnail;
    if (!t.thumb || !t.tlength || t.tlength>12*1024*1024 || !t.twidth || !t.theight ||
        t.twidth>4096 || t.theight>4096 || t.twidth*t.theight>9*1024*1024) return nullptr;
    if (t.tformat==LIBRAW_THUMBNAIL_BITMAP) {
        if (t.tcolors!=3 || t.tlength!=3u*t.twidth*t.theight) return nullptr;
    } else if (t.tformat!=LIBRAW_THUMBNAIL_JPEG) return nullptr;
    meta[41]=t.twidth; meta[42]=t.theight;
    meta[43]=t.tformat==LIBRAW_THUMBNAIL_JPEG ? 1 : 3;
    meta[44]=t.tlength;
    auto *bytes=static_cast<uint8_t*>(std::malloc(t.tlength));
    if (bytes) std::memcpy(bytes,t.thumb,t.tlength);
    return bytes;
}

// A one-channel DNG has no mosaic to interpolate and all four white-balance
// coefficients are unity. Keep LibRaw's unpacker, linearization tables,
// crop, margin and black-level adjustment, then apply the same float scale,
// truncation and saturation as scale_colors_loop in one forward scan.
// On any other layout dcraw_process starts from the saved rawdata again.
uint16_t *monoPlane(const libraw_raw_inset_crop_t &crop,int dx,int dy) {
    auto &d = raw->imgdata;
    if (!d.idata.dng_version || d.idata.filters || d.idata.colors != 1 ||
        !d.rawdata.raw_image || d.rawdata.float_image ||
        d.rawdata.ioparams.zero_is_bad || d.rawdata.ioparams.fuji_width)
        return nullptr;
    raw->raw2image_start();
    raw->adjust_bl();
    const auto &s=d.sizes;
    const auto &c=d.color;
    // LibRaw applies a repeating black map only when BOTH dimensions
    // are present. Some monochrome PEF/DNGs report an empty 1×0 map.
    if ((c.cblack[4] && c.cblack[5]) || c.cblack[0]>65535 ||
        c.maximum<=c.black || c.maximum>65535 || s.pixel_aspect!=1 ||
        !valid(s.raw_width,s.raw_height) || s.raw_pitch%2 ||
        s.raw_pitch/2<s.raw_width || s.raw_pitch/2>pixelLimit/s.raw_height ||
        s.left_margin+s.width>s.raw_width || s.top_margin+s.height>s.raw_height) return nullptr;
    const auto [left,top,w,h]=activeFrame(s,crop,dx,dy,false);
    if (!valid(w,h)) return nullptr;
    auto *plane=d.rawdata.raw_image;
    const float mul=65535.f / (c.maximum-c.black);
    const unsigned black=c.cblack[0];
    const sensor::Scale vector(black,black,mul,mul);
    for (unsigned y=0; y<h; ++y) {
        const auto *row=plane+size_t(y+top+s.top_margin)*(s.raw_pitch/2)+left+s.left_margin;
        auto *dst=plane+size_t(y)*w;
        unsigned x=0;
        for (;x+8<=w;x+=8) wasm_v128_store(dst+x,vector(row+x));
        for (; x<w; ++x) {
            unsigned value=row[x];
            dst[x]=uint16_t(std::min(65535.f,float(value>black?value-black:0u)*mul));
        }
    }
    meta[0]=w; meta[1]=h; meta[12]=2.f;
    meta[13]=meta[17]=meta[21]=1.f;
    meta[36]=left; meta[37]=top; meta[38]=s.left_margin; meta[39]=s.top_margin;
    meta[45]=1;
    return plane;
}

// The fallback runs on the *same* in-memory plane even if an adapter
// disappears mid-export. No second disk read, entropy decode or WB pass.
uint16_t *finishMosaic() {
    if (!raw || !mosaic.pixels) return nullptr;
    const auto w=mosaic.width,h=mosaic.height;
    if(meta[46]){
        const unsigned bw=meta[0],bh=meta[1];
        rgb.resize(size_t(bw)*bh);
        mosaic.bin(rgb.front().data(),meta[36],meta[37],bw,bh);
        return rgb.front().data();
    }
    rgb.resize(size_t(w)*h);
    raw->packed(mosaic.pixels,mosaic.pattern,rgb.front().data(),w,h);
    const unsigned left=meta[36],top=meta[37],columns=meta[0],rows=meta[1];
    if(left || top || columns!=w)for(unsigned y=0;y<rows;y++)
        std::memmove(rgb.data()+y*columns,rgb.data()+(y+top)*w+left,columns*sizeof(Pixel));
    meta[42]=1;
    return rgb.front().data();
}

uint16_t *scaledBayer(FrameBounds full,bool bin,bool defer) {
    const auto w0=raw->imgdata.sizes.width,h0=raw->imgdata.sizes.height;
    if (!valid(full.width,full.height) || !valid(w0,h0) ||
        full.left+full.width>w0 || full.top+full.height>h0 ||
        !mosaic.read(*raw,w0,h0)) return nullptr;
    const auto &c=raw->imgdata.color;
    const auto &s=raw->imgdata.sizes;
    meta[0]=full.width;meta[1]=full.height;
    meta[12]=2.f/(c.pre_mul[1]>.001f?c.pre_mul[1]:1.f);
    for(unsigned i=0;i<3;i++)for(unsigned j=0;j<3;j++)meta[13+i*3+j]=c.rgb_cam[i][j];
    meta[36]=full.left; meta[37]=full.top;
    meta[38]=s.left_margin;meta[39]=s.top_margin;
    meta[43]=mosaic.pattern;
    if(bin){
        const unsigned w=full.width/2,h=full.height/2;
        meta[46]=full.width;meta[47]=full.height;
        meta[0]=w;meta[1]=h;
        // A deferred board can consume the R16UI sensor plane directly.
        // finishMosaic() bins on the CPU if GPU staging is unavailable.
    }
    if (!defer) return finishMosaic();
    meta[44]=mosaic.width;meta[48]=mosaic.height;
    return mosaic.pixels;
}

uint16_t *camera(uint8_t *bytes, size_t length, int flags) {
    bool half=flags & Half;
    raw = std::make_unique<FrameReader>();
    auto &d = raw->imgdata;
    auto &p = d.params;
    // Keep balanced camera RGB. Converting through LibRaw's 16-bit sRGB output
    // would clamp negative lobes and camera colours above display white.
    p.output_bps = 16;
    p.output_color = 0;
    p.gamm[0] = p.gamm[1] = 1;
    p.use_camera_wb = 1;
    p.use_camera_matrix = 1;
    p.use_auto_wb = 0;
    p.no_auto_bright = 1;
    p.adjust_maximum_thr = 0;
    p.highlight = 1; // scale all WB multipliers by their MAX, retain headroom
    p.half_size = half;
    p.user_qual = 3;
    int rc = raw->open_buffer(bytes, length);
    if (rc) return fail(LibRaw::strerror(rc));
    auto &s = d.sizes;
    auto &c = d.color;
    if (!valid(s.width, s.height)) return fail("RAW dimensions exceed memory budget");
    describeCamera(*raw);
    const auto crop = s.raw_inset_crops[0];
    // Inset coordinates are absolute in the raw sensor. After raw2image(),
    // the black margins have already been removed from imgdata.image.
    const int dx = int(crop.cleft) - int(s.left_margin);
    const int dy = int(crop.ctop) - int(s.top_margin);
    rc = raw->unpackFrame(bytes,length,flags&(CompactDNG|BoardPreview));
    meta[41]=raw->fastScan;
    if (rc) return fail(LibRaw::strerror(rc));
    // A single photosite channel has no colour balance. LibRaw's fallback
    // estimates a very small multiplier from the lone populated plane when
    // the camera does not provide RGB gains. That can quantize a monochrome
    // DNG down to single-digit codes before our float renderer sees it.
    meta[40] = d.idata.colors;
    if (d.idata.colors == 1) {
        p.use_camera_wb = 0;
        p.use_auto_wb = 0;
        std::fill_n(p.user_mul, 4, 1.f);
    }
    if (!meta[2] && c.raw_bps) meta[2] = c.raw_bps;
    if (!meta[2] && c.maximum) meta[2] = std::ceil(std::log2(double(c.maximum) + 1));
    if (!half && (flags & CompactDNG)) {
        if (auto *plane=monoPlane(crop,dx,dy)) return plane;
    }
    // A board card needs only 640 pixels. Bin a conventional 2x2 CFA in
    // LibRaw before averaging it down. Never use this path for an export,
    // the loupe or a native preview. Preserve the full crop for the catalog.
    const auto full=activeFrame(s,crop,dx,dy,false);
    const unsigned pattern=d.idata.filters;
    const bool bin=!half && (flags & BoardPreview) && d.idata.dng_version &&
        d.idata.colors==3 && d.idata.filters>1000 && d.rawdata.raw_image &&
        standardBayer(pattern) &&
        !d.rawdata.ioparams.fuji_width && s.pixel_aspect==1 &&
        c.cam_mul[0]>0 && c.cam_mul[1]>0 && c.cam_mul[2]>0 &&
        !(1 & (full.width|full.height|full.left|full.top|s.width|s.height)) &&
        std::max(full.width,full.height)>=1920;
    if (!half && (flags&CompactDNG) && d.idata.dng_version &&
        d.idata.colors==3 && standardBayer(pattern) && valid(s.raw_width,s.raw_height)) {
        if (auto *out=scaledBayer(full,bin,(flags&DeferBayer)&&(bin||!(flags&BoardPreview))))return out;
    }
    if (bin) {
        p.half_size=1;
        half=true;
    }
    if ((flags & CompactDNG) && !half && d.idata.dng_version && d.idata.colors==3 &&
        standardBayer(pattern) && !d.rawdata.ioparams.fuji_width)
        raw->enableBayer();
    rc = raw->dcraw_process();
    meta[42]=raw->fastBayer;
    if (rc) return fail(LibRaw::strerror(rc));
    const auto [left,top,w,h] = activeFrame(s,crop,dx,dy,half);
    if (!valid(w,h) || !d.image) return fail("Invalid LibRaw output");
    meta[0] = w; meta[1] = h;
    meta[36] = left; meta[37] = top;
    meta[38] = s.left_margin; meta[39] = s.top_margin;
    if (bin) {
        if (w*2!=full.width || h*2!=full.height ||
            left*2!=full.left || top*2!=full.top)
            return fail("Unsupported CFA preview geometry");
        meta[36]=full.left;meta[37]=full.top;
        meta[46]=full.width;meta[47]=full.height;
    }
    // Scene-referred diffuse white = 50% of the usable green photosite range.
    // No auto-brightness or content-dependent scale.
    meta[12] = 2.f / (c.pre_mul[1] > .001f ? c.pre_mul[1] : 1.f);
    for (int i=0; i<3; ++i) {
        for (int j=0; j<3; ++j)
            meta[13+i*3+j] = d.idata.colors == 1 ? float(i == j) : c.rgb_cam[i][j];
    }
    if (!std::isfinite(meta[12])) return fail("Invalid white balance");
    if (d.idata.colors == 4) {
        for (size_t i=0; i<size_t(s.width)*s.height; ++i) {
            auto &v = d.image[i];
            v[1] = (unsigned(v[1])+v[3])/2;
        }
        for (int i=0; i<3; ++i) meta[14+i*3] += c.rgb_cam[i][3];
    }
    if (d.idata.colors == 1)
        for (size_t i=0; i<size_t(s.width)*s.height; ++i)
            d.image[i][1] = d.image[i][2] = d.image[i][0];
    if (left || top || w != s.width)
        for (unsigned y=0; y<h; ++y)
            std::memmove(d.image+y*w, d.image+(y+top)*s.width+left, w*sizeof(Pixel));
    return &d.image[0][0];
}

// Exact sensor-pixel area weights. Keep the ungraded camera samples in
// float until the normal GPU matrix and orientation pass. Computing this
// while the plane is resident avoids uploading 200 MB for a 640 px card.
template<int stride>
float *reduceCamera(const uint16_t *src, unsigned w, unsigned h) {
    const unsigned width=meta[0], height=meta[1];
    if (!w || !h || w>width || h>height || w>1024 || h>1024) return nullptr;
    reduced.assign(w*h,{});
    const double norm=1./(65535.*width*height);
    constexpr int channels=stride==1?1:3;
    for (unsigned y=0; y<h; ++y) {
        const unsigned low=y*height,high=low+height;
        for (unsigned row=low/h; row*h<high; ++row) {
            const auto *line=src+size_t(row)*width*stride;
            const unsigned dy=std::min(high,(row+1)*h)-std::max(low,row*h);
            for (unsigned x=0; x<w; ++x) {
                const unsigned lo=x*width, hi=lo+width;
                const unsigned a=lo/w,b=(hi-1)/w;
                unsigned sums[channels]{};
                for (unsigned k=a+1;k<b;++k)
                    for(int c=0;c<channels;++c)sums[c]+=line[k*stride+c];
                for(int c=0;c<channels;++c) {
                    // One row's numerator never exceeds 65535 * width.
                    unsigned sum=sums[c]*w + line[a*stride+c]*(std::min(hi,(a+1)*w)-lo);
                    if (b>a) sum+=line[b*stride+c]*(hi-b*w);
                    reduced[y*w+x][c]+=float(double(sum)*dy*norm);
                }
            }
        }
    }
    if constexpr (stride==1) for(auto &px:reduced)px[1]=px[2]=px[0];
    return reduced.front().data();
}

struct Bytes {
    const uint8_t *data;
    size_t length;
    size_t pos;
};
tmsize_t readTIFF(thandle_t handle, void *out, tmsize_t count) {
    auto &b = *static_cast<Bytes*>(handle);
    if (count < 0 || b.pos > b.length) return -1;
    const size_t n = std::min(b.length-b.pos, size_t(count));
    std::memcpy(out, b.data+b.pos, n);
    b.pos += n;
    return n;
}
toff_t seekTIFF(thandle_t handle, toff_t off, int whence) {
    auto &b = *static_cast<Bytes*>(handle);
    uint64_t next = off + (whence == SEEK_SET ? 0 : whence == SEEK_CUR ? b.pos : b.length);
    if (next > b.length) return toff_t(-1);
    b.pos = size_t(next);
    return next;
}
// Matrix/shaper profiles have three TRCs and three PCS-D50 colorants.
// Pass the unmodified codes, the TRCs and a matrix to the shader. Going
// through an unsigned sRGB intermediate would discard out-of-gamut values.
std::array<std::array<float,4>,65536> response;
using Matrix = std::array<double,9>;
bool colorants(cmsHPROFILE handle, Matrix &columns) {
    constexpr cmsTagSignature tags[] = {cmsSigRedColorantTag,cmsSigGreenColorantTag,cmsSigBlueColorantTag};
    for (unsigned i=0;i<3;++i) {
        auto p=static_cast<const cmsCIEXYZ*>(cmsReadTag(handle,tags[i]));
        if (!p || !std::isfinite(p->X+p->Y+p->Z)) return false;
        columns[i]=p->X;
        columns[3+i]=p->Y;
        columns[6+i]=p->Z;
    }
    return true;
}
bool matrixProfile(cmsHPROFILE input, cmsHPROFILE output, unsigned steps) {
    const bool gray=cmsGetColorSpace(input)==cmsSigGrayData;
    if (!gray && (cmsGetColorSpace(input)!=cmsSigRgbData || !cmsIsMatrixShaper(input) ||
        cmsIsCLUT(input,INTENT_RELATIVE_COLORIMETRIC,LCMS_USED_AS_INPUT))) return false;
    double m[9]={1.,0.,0.,0.,1.,0.,0.,0.,1.};
    if (!gray) {
        Matrix s,t;
        if (!colorants(input,s) || !colorants(output,t))return false;
        const auto &[a,b,c,d,e,f,g,h,i]=t;
        const double inv[9]={e*i-f*h,c*h-b*i,b*f-c*e,f*g-d*i,a*i-c*g,c*d-a*f,d*h-e*g,b*g-a*h,a*e-b*d};
        const double det=a*inv[0]+b*inv[3]+c*inv[6];
        if (std::abs(det)<1.e-10)return false;
        for (unsigned y=0;y<3;++y) for (unsigned x=0;x<3;++x) {
            m[3*y+x]=(inv[3*y]*s[x]+inv[3*y+1]*s[x+3]+inv[3*y+2]*s[x+6])/det;
            if (!std::isfinite(m[3*y+x]))return false;
        }
    }
    constexpr cmsTagSignature curves[]={cmsSigRedTRCTag,cmsSigGreenTRCTag,cmsSigBlueTRCTag};
    for (unsigned channel=0;channel<3;++channel) {
        auto trc=static_cast<cmsToneCurve*>(cmsReadTag(input,gray?cmsSigGrayTRCTag:curves[channel]));
        if (!trc)return false;
        for (unsigned code=0;code<steps;++code) {
            float value=cmsEvalToneCurveFloat(trc,float(code)/(steps-1));
            if (!std::isfinite(value))return false;
            response[code][channel]=value;
        }
    }
    for (int i=0;i<9;++i)meta[13+i]=float(m[i]);
    return true;
}
void profile(const void *data, unsigned size, bool browser=false) {
    if (!data || !size) return;
    meta[23]=-1;
    auto input=cmsOpenProfileFromMem(data,size);
    if (!input) return;
    auto output=cmsCreate_sRGBProfile();
    if (!output){ cmsCloseProfile(input);return; }
    char label[256]={};
    cmsGetProfileInfoASCII(input,cmsInfoDescription,"en","US",label,sizeof(label)-1);
    strings[5]=label;
    if (matrixProfile(input,output,browser?256:65536)) meta[23]=2;
    else if (!browser && cmsGetColorSpace(input)==cmsSigRgbData) {
        auto transform=cmsCreateTransform(input,TYPE_RGBA_16,output,TYPE_RGBA_16,
                                          INTENT_RELATIVE_COLORIMETRIC,
                                          cmsFLAGS_BLACKPOINTCOMPENSATION | cmsFLAGS_COPY_ALPHA);
        if (transform) {
            cmsDoTransform(transform,rgb.data(),rgb.data(),rgb.size());
            cmsDeleteTransform(transform);
            meta[23]=1;
        }
    }
    cmsCloseProfile(input);
    cmsCloseProfile(output);
}
uint16_t *tiffImage(uint8_t *data, size_t length) {
    Bytes bytes{data,length,0};
    std::unique_ptr<TIFF, decltype(&TIFFClose)> file(
        TIFFClientOpen("memory", "rm", &bytes, readTIFF,
            [](thandle_t, void*, tmsize_t)->tmsize_t{return -1;}, seekTIFF,
            [](thandle_t){return 0;}, [](thandle_t h)->toff_t{return static_cast<Bytes*>(h)->length;},
            nullptr,nullptr), TIFFClose);
    auto t = file.get();
    if (!t) return fail("Invalid TIFF");
    uint32_t w=0,h=0;
    uint16_t b=0, spp=1, color=1, layout=1, orientation=1, format=1;
    TIFFGetField(t, TIFFTAG_IMAGEWIDTH, &w);
    TIFFGetField(t, TIFFTAG_IMAGELENGTH, &h);
    TIFFGetFieldDefaulted(t, TIFFTAG_BITSPERSAMPLE, &b);
    TIFFGetFieldDefaulted(t, TIFFTAG_SAMPLESPERPIXEL, &spp);
    TIFFGetFieldDefaulted(t, TIFFTAG_PHOTOMETRIC, &color);
    TIFFGetFieldDefaulted(t, TIFFTAG_PLANARCONFIG, &layout);
    TIFFGetFieldDefaulted(t, TIFFTAG_ORIENTATION, &orientation);
    TIFFGetFieldDefaulted(t, TIFFTAG_SAMPLEFORMAT, &format);
    if (!valid(w,h) || (b!=8 && b!=16) || spp>8 || !spp ||
        format != SAMPLEFORMAT_UINT || (color>2 || (color==2 && spp<3)))
        return fail("TIFF: expected RGB or gray unsigned 8/16-bit samples");
    meta[0]=w; meta[1]=h; meta[2]=b; meta[3]=orientation;
    rgb.assign(w*h, Pixel{0,0,0,65535});
    const bool planar = layout==PLANARCONFIG_SEPARATE;
    const bool tiled = TIFFIsTiled(t);
    uint32_t tw=w, th=1;
    if (tiled) {
        TIFFGetField(t, TIFFTAG_TILEWIDTH, &tw);
        TIFFGetField(t, TIFFTAG_TILELENGTH, &th);
    }
    const auto len = tiled ? TIFFTileSize(t) : TIFFScanlineSize(t);
    if (len<=0 || len>268435456 || !valid(tw,th) ||
        uint64_t(len) < uint64_t(tw)*th*(planar?1:spp)*(b/8))
        return fail("Invalid TIFF block size");
    std::vector<uint8_t> buf(len);
    unsigned count = std::min<int>(spp, color == 2 ? 4 : 2);
    for (unsigned p=0; p<(planar?count:1u); ++p)
        for (uint32_t y=0; y<h; y+=th) for (uint32_t x=0; x<w; x+=tw) {
            if ((tiled ? TIFFReadTile(t,buf.data(),x,y,0,p) : TIFFReadScanline(t,buf.data(),y,p)) < 0)
                return fail("Truncated TIFF");
            for (uint32_t row=0; row<std::min(th,h-y); ++row)
                for (uint32_t col=0; col<std::min(tw,w-x); ++col) {
                    auto &dst=rgb[(y+row)*w+x+col];
                    size_t src=(row*tw+col)*(planar?1u:spp);
                    for (unsigned c=p; c<(planar?p+1:count); ++c,++src) {
                        const uint16_t v=b==16 ? reinterpret_cast<uint16_t*>(buf.data())[src] : 257u*buf[src];
                        if (color==2) dst[c]=v;
                        else if (!c) dst[0]=dst[1]=dst[2]=color ? v : 65535-v;
                        else dst[3]=v;
                    }
                }
        }
    void *icc=nullptr;
    uint32_t size=0;
    if (TIFFGetField(t, TIFFTAG_ICCPROFILE, &size, &icc)) profile(icc,size);
    return rgb.front().data();
}
void readPNG(png_structp png, png_bytep dst, size_t n) {
    auto &b=*static_cast<Bytes*>(png_get_io_ptr(png));
    if (n > b.length-b.pos) png_error(png,"Truncated PNG");
    std::memcpy(dst,b.data+b.pos,n);
    b.pos+=n;
}
uint16_t *pngImage(uint8_t *data, size_t length) {
    Bytes bytes{data,length,0};
    auto png=png_create_read_struct(PNG_LIBPNG_VER_STRING,nullptr,nullptr,nullptr);
    if (!png) return fail("PNG allocation");
    auto info=png_create_info_struct(png);
    if (!info || setjmp(png_jmpbuf(png))) {
        png_destroy_read_struct(&png,&info,nullptr);
        return fail("Invalid PNG");
    }
    png_set_read_fn(png,&bytes,readPNG);
    png_read_info(png,info);
    auto w=png_get_image_width(png,info), h=png_get_image_height(png,info);
    if (!valid(w,h)) png_error(png,"Invalid PNG dimensions");
    int color=png_get_color_type(png,info);
    meta[0]=w; meta[1]=h; meta[2]=png_get_bit_depth(png,info); meta[3]=1;
    if (color==PNG_COLOR_TYPE_PALETTE) png_set_palette_to_rgb(png);
    if (color==PNG_COLOR_TYPE_GRAY || color==PNG_COLOR_TYPE_GRAY_ALPHA) png_set_gray_to_rgb(png);
    if (png_get_valid(png,info,PNG_INFO_tRNS)) png_set_tRNS_to_alpha(png);
    else if (!(color & PNG_COLOR_MASK_ALPHA)) png_set_add_alpha(png,65535,PNG_FILLER_AFTER);
    png_set_expand_16(png);
    png_set_swap(png);
    int passes=png_set_interlace_handling(png);
    png_read_update_info(png,info);
    if (png_get_rowbytes(png,info)!=w*8) png_error(png,"Unsupported PNG layout");
    rgb.resize(w*h);
    for (int k=0; k<passes; ++k)
        for (unsigned y=0; y<h; ++y)
            png_read_row(png,reinterpret_cast<uint8_t*>(rgb.data()+w*y),nullptr);
    png_read_end(png,nullptr);
    png_charp name;
    png_bytep icc;
    png_uint_32 n;
    int compression;
    if (png_get_iCCP(png,info,&name,&compression,&icc,&n)) profile(icc,n);
    if (meta[23]<=0 && !png_get_valid(png,info,PNG_INFO_sRGB)) {
        double gamma=0;
        const bool power=png_get_gAMA(png,info,&gamma) && gamma>.05 && gamma<5.;
        cmsCIExyY white{0,0,1};
        cmsCIExyYTRIPLE primaries{{0,0,1},{0,0,1},{0,0,1}};
        if (png_get_cHRM(png,info,&white.x,&white.y,&primaries.Red.x,&primaries.Red.y,
            &primaries.Green.x,&primaries.Green.y,&primaries.Blue.x,&primaries.Blue.y)) {
            auto out=cmsCreate_sRGBProfile();
            auto trc=power?cmsBuildGamma(nullptr,1./gamma):
                (out?static_cast<cmsToneCurve*>(cmsReadTag(out,cmsSigRedTRCTag)):nullptr);
            cmsToneCurve *curves[]={trc,trc,trc};
            auto input=trc?cmsCreateRGBProfile(&white,&primaries,curves):nullptr;
            if (input && out && matrixProfile(input,out,65536))meta[23]=3;
            if (power && trc)cmsFreeToneCurve(trc);
            if (input)cmsCloseProfile(input);
            if (out)cmsCloseProfile(out);
        }
        if (power && meta[23]!=3)meta[22]=1/gamma;
    }
    png_destroy_read_struct(&png,&info,nullptr);
    return rgb.front().data();
}
} // namespace

extern "C" {
EMSCRIPTEN_KEEPALIVE void release_image() {
    raw.reset();
    mosaic={};
    decltype(labTables)().swap(labTables);
    decltype(sampleRGB)().swap(sampleRGB);
    std::vector<Pixel>().swap(rgb);
    decltype(reduced)().swap(reduced);
}
EMSCRIPTEN_KEEPALIVE uint16_t *complete_mosaic() {
    try{return finishMosaic();}catch(...){return nullptr;}
}
EMSCRIPTEN_KEEPALIVE const float *lab_table(){
    if(!raw||!mosaic.pixels)return nullptr;
    try{
        labTables.resize(3*65536*4);
        raw->tables(labTables.data());
        return labTables.data();
    }catch(...){return nullptr;}
}
EMSCRIPTEN_KEEPALIVE const uint16_t *bayer_check(unsigned x,unsigned y,unsigned w,unsigned h){
    if(!raw || !mosaic.pixels || w<24 || h<24 || w>256 || h>256 ||
       ((x|y)&1) || x>mosaic.width-w || y>mosaic.height-h ||
       w>mosaic.width || h>mosaic.height) return nullptr;
    try{
        std::vector<uint16_t> patch(w*h);
        for(unsigned i=0;i<h;i++)std::copy_n(mosaic.pixels+(y+i)*mosaic.width+x,w,patch.data()+i*w);
        sampleRGB.resize(w*h);
        raw->packed(patch.data(),mosaic.pattern,sampleRGB.front().data(),w,h);
        return sampleRGB.front().data();
    }catch(...){return nullptr;}
}
EMSCRIPTEN_KEEPALIVE float *camera_proxy(unsigned w,unsigned h) {
    if(!raw)return nullptr;
    try {
        if(meta[45]==1)return reduceCamera<1>(raw->imgdata.rawdata.raw_image,w,h);
        if(mosaic.pixels&&!rgb.empty())return reduceCamera<4>(rgb.front().data(),w,h);
        if(raw->imgdata.image)return reduceCamera<4>(&raw->imgdata.image[0][0],w,h);
    }catch(...){return nullptr;}
    return nullptr;
}
EMSCRIPTEN_KEEPALIVE const char *description(int i) {
    return i >= 0 && i < 7 ? strings[i].c_str() : "";
}
EMSCRIPTEN_KEEPALIVE float *color_response() { return response.front().data(); }
EMSCRIPTEN_KEEPALIVE int inspect_icc(uint8_t *bytes, unsigned size) {
    strings[5].clear();
    meta[23]=0;
    profile(bytes,size,true);
    return int(meta[23]);
}
EMSCRIPTEN_KEEPALIVE uint8_t *index_preview(int size) {
    if (size<=0) return nullptr;
    release_image();
    std::fill(std::begin(meta),std::end(meta),0.f);
    for (auto &s : strings) s.clear();
    try { return indexPreview(size); }
    catch (...) { return nullptr; }
}
EMSCRIPTEN_KEEPALIVE float *image_info() { return meta; }
EMSCRIPTEN_KEEPALIVE uint16_t *decode_image(int kind, uint8_t *bytes, size_t length, int flags) {
    release_image();
    std::fill(std::begin(meta),std::end(meta),0.f);
    for (auto &s : strings) s.clear();
    try {
        if (kind == 1) return camera(bytes,length,flags);
        if (kind == 2) return tiffImage(bytes,length);
        if (kind == 3) return pngImage(bytes,length);
        return fail("Unsupported input");
    } catch (const std::exception &e) {
        return fail(e.what());
    } catch (...) {
        return fail("Decoder error");
    }
}
}
