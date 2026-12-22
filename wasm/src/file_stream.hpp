#pragma once
#include <emscripten.h>
#include <libraw/libraw.h>
#include <algorithm>
#include <array>
#include <cstdint>
#include <cstdio>
#include <cstring>

// FileReaderSync is confined to the indexing worker. Read one page only
// when LibRaw actually seeks to it. Never retain a File across calls.
EM_JS(int, fetch_page, (uint8_t *out, int offset, int length), {
    return Module['readFramePage'](out, offset, length);
});

class FrameStream final : public LibRaw_abstract_datastream {
    static constexpr int pageSize=64*1024;
    std::array<std::uint8_t,pageSize> page;
    INT64 position=0, length, begin=-1, end=0;
    int budget=128; // An exceptional header falls back to regular RAW import.
    bool bad=false;

    void load(){
        if (position>=begin && position<end) return;
        begin=(position/pageSize)*pageSize;
        end=std::min(begin+pageSize,length);
        if (--budget<0 || !fetch_page(page.data(),int(begin),int(end-begin))) {
            bad=true;
            throw LIBRAW_EXCEPTION_IO_EOF;
        }
    }
public:
    explicit FrameStream(int bytes):length(bytes){}
    int valid() override { return length>0 && !bad; }
    INT64 size() override { return length; }
    INT64 tell() override { return position; }
    int eof() override { return bad || position>=length; }
    int seek(INT64 offset,int whence) override {
        const INT64 base=whence==SEEK_SET ? 0 : whence==SEEK_CUR ? position : whence==SEEK_END ? length : -1;
        if (base<0) return -1;
        // Match LibRaw_buffer_datastream, including a seek beyond either end.
        position=offset < -base ? 0 : offset > length-base ? length : base+offset;
        return 0;
    }
    int read(void *output,size_t unit,size_t count) override {
        if (!unit || !count || eof()) return 0;
        const size_t available=size_t(length-position);
        const size_t total=count>available/unit ? available : count*unit;
        size_t done=0;
        while (done<total){
            load();
            const size_t n=std::min(total-done,size_t(end-position));
            std::memcpy(static_cast<uint8_t*>(output)+done,page.data()+(position-begin),n);
            done+=n;
            position+=n;
        }
        return int(done/unit+(done%unit!=0));
    }
    int get_char() override {
        if (eof()) return -1;
        load();
        return page[size_t(position++-begin)];
    }
    char *gets(char *out,int limit) override {
        if (limit<=0 || eof()) return nullptr;
        int n=0;
        while (n+1<limit && !eof()){
            out[n++]=char(get_char());
            if (out[n-1]=='\n') break;
        }
        out[n]=0;
        return out;
    }
    int scanf_one(const char *format,void *value) override {
        if (length-position<24 || eof()) return 0;
        char prefix[25]={};
        const auto saved=position;
        read(prefix,1,24);
        LibRaw_buffer_datastream view(prefix,sizeof(prefix));
        const int result=view.scanf_one(format,value);
        position=saved+std::min<INT64>(24,view.tell());
        return result;
    }
};
