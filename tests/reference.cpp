// Native LibRaw C API. Exercise dcraw_make_mem_image rather than the JS
// wrapper's in-place crop of raw->imgdata.image.
#include <libraw/libraw.h>
#include <cstdint>
#include <cstdlib>
#include <cstdio>
#include <memory>
int main(int argc, char** argv) {
    if (argc!=2) return 10;
    std::unique_ptr<libraw_data_t, decltype(&libraw_close)> raw(libraw_init(0),libraw_close);
    if(!raw) return 11;
    auto d=raw.get();
    d->params.use_camera_wb=1;
    d->params.use_camera_matrix=1;
    if(libraw_open_file(d,argv[1])!=LIBRAW_SUCCESS) return 12;
    const auto area=d->sizes.raw_inset_crops[0];
    int x0=int(area.cleft)-d->sizes.left_margin,y0=int(area.ctop)-d->sizes.top_margin;
    int w=area.cwidth,h=area.cheight;
    const unsigned white=d->color.maximum;
    if(libraw_unpack(d)!=LIBRAW_SUCCESS) return 12;
    auto& p=d->params;
    p.user_flip=0;
    p.user_qual=3;
    p.output_bps=16;
    p.output_color=0;
    p.use_camera_wb=1;
    p.use_auto_wb=0;
    p.use_camera_matrix=1;
    p.gamm[0]=p.gamm[1]=1;
    p.highlight=1;
    p.no_auto_bright=1;
    p.adjust_maximum_thr=0;
    if(libraw_dcraw_process(d)!=LIBRAW_SUCCESS)return 13;
    int error=0;
    auto img=libraw_dcraw_make_mem_image(d,&error);
    if(!img||error||img->bits!=16||img->colors!=3)return 14;
    if(x0<0||y0<0||x0+w>img->width||y0+h>img->height||!w||!h){
        x0=y0=0; w=img->width; h=img->height;
    }
    if(w<=32||h<=32)return 15;
    const uint32_t header[]={img->width,img->height,unsigned(w),unsigned(h),unsigned(x0),unsigned(y0),white};
    std::fwrite(header,sizeof(header),1,stdout);
    for(int i=0;i<768;i++) {
        const int x=x0+16+((i*1691+19)%(w-32));
        const int y=y0+16+((i*2293+63)%(h-32));
        std::fwrite(img->data+(y*img->width+x)*6,2,3,stdout);
    }
    libraw_dcraw_clear_mem(img);
    return 0;
}

