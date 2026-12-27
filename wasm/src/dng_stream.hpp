#pragma once
#include <libraw/libraw.h>
#include <array>
#include <cstdint>
#include <cstring>
#include <climits>
#include "dng_ahd.hpp"

// One lossless JPEG scan in a 14-bit DNG strip. LibRaw still owns the TIFF
// parser, JPEG headers, Huffman expansion, linearization, black masks and
// sensor allocation. Specialize only the common two-component, predictor 1
// scan. No reads outside StripByteCounts, including look-ahead at EOI.
class HorizontalScan {
    static constexpr unsigned prefixBits=13;
    const uint8_t *pos, *end;
    uint64_t bits=0;
    unsigned count=0;
    std::array<int32_t,1u<<prefixBits> table;

    static int difference(unsigned x,unsigned width) {
        return width && x<(1u<<(width-1)) ? int(x)-int((1u<<width)-1) : int(x);
    }
    bool configure(const uint16_t *codes) {
        if (!codes || !codes[0] || codes[0]>prefixBits) return false;
        for (unsigned k=0;k<table.size();k++) {
            const unsigned entry=codes[1+(k>>(prefixBits-codes[0]))];
            const unsigned length=entry>>8,width=entry&255;
            if (length>prefixBits || width>14) return false;
            // A zero length denotes an unused prefix. Reject it if reached.
            if (!length) {table[k]=0;continue;}
            if (length+width<=prefixBits) {
                const auto x=(k>>(prefixBits-length-width))&((1u<<width)-1);
                table[k]=difference(x,width)*65536+int(length+width);
            } else table[k]=int(width*256+length+width);
        }
        return true;
    }
    void refill() {
        if (end-pos>=4) {
            uint32_t word;
            std::memcpy(&word,pos,4);
            // Test for any 0xff byte before consuming a whole word.
            const uint32_t z=~word;
            if (!((z-0x01010101u)&~z&0x80808080u)) {
                bits=(bits<<32)|__builtin_bswap32(word);
                pos+=4;count+=32;
                return;
            }
        }
        for (int i=0;i<4 && pos<end;i++) {
            if (*pos==255 && (end-pos<2 || pos[1]!=0)) break;
            bits=(bits<<8)|*pos;
            count+=8;pos+=1+(*pos==255);
        }
    }
    bool next(int &predictor) {
        if (count<prefixBits+14) refill();
        if (!count) return false;
        const uint32_t head=uint32_t((bits<<(64-count))>>32);
        const int32_t entry=table[head>>(32-prefixBits)];
        const unsigned length=entry&255;
        if (!length || length>count) return false;
        const unsigned width=(entry>>8)&255;
        int delta=entry>>16;
        if (width) delta=difference((head>>(32-length))&((1u<<width)-1),width);
        count-=length;
        predictor+=delta;
        return unsigned(predictor)<16384;
    }
public:
    HorizontalScan(const uint8_t *begin,const uint8_t *limit):pos(begin),end(limit){}
    bool unpack(const jhead &header,uint16_t *dst,const uint16_t *linear) {
        if (header.huff[0]!=header.huff[1] || !configure(header.huff[0])) return false;
        int first=8192,second=8192;
        for (int row=0;row<header.high;row++) {
            int a=first,b=second;
            for (int col=0;col<header.wide;col++) {
                if (!next(a)||!next(b)) return false;
                if (!col) {first=a;second=b;}
                *dst++=linear[a];
                *dst++=linear[b];
            }
        }
        return count<=7 && end-pos>=2 && pos[0]==255 && pos[1]==217;
    }
};

class FrameReader final : public BayerReader {
    const uint8_t *input=nullptr;
    size_t limit=0;
    void loadHorizontal() {
        load_raw=&FrameReader::lossless_dng_load_raw;
        auto *stream=libraw_internal_data.internal_data.input;
        const auto begin=stream->tell();
        const auto &s=imgdata.sizes;
        jhead j{};
        bool complete=false;
        if (ljpeg_start(&j,0)) {
            const auto cursor=stream->tell();
            if (j.algo==0xc3 && j.bits==14 && j.clrs==2 && j.psv==1 && !j.sraw &&
                j.restart==INT_MAX && j.wide*2==s.raw_width && j.high==s.raw_height &&
                imgdata.rawdata.raw_image && s.raw_pitch==2u*s.raw_width &&
                cursor>begin && uint64_t(cursor)<limit) {
                HorizontalScan scan(input+cursor,input+limit);
                complete=scan.unpack(j,imgdata.rawdata.raw_image,imgdata.color.curve);
            }
        }
        ljpeg_end(&j);
        if (complete) {
            fastScan=true;
            stream->seek(begin+4,SEEK_SET); // same postcondition as LibRaw
        } else {
            stream->seek(begin,SEEK_SET);
            lossless_dng_load_raw();
        }
    }
public:
    using LibRaw::adjust_bl;
    bool fastScan=false;
    int unpackFrame(const uint8_t *bytes,size_t length,bool optimize) {
        const auto &u=libraw_internal_data.unpacker_data;
        const auto &i=imgdata.idata;
        const auto standard=load_raw;
        // LibRaw allocates one ushort per pixel for either of these layouts.
        // Restore its original loader before black-level processing.
        if (optimize && standard==&FrameReader::lossless_dng_load_raw &&
            i.dng_version && (i.filters||i.colors==1) && i.raw_count==1 &&
            u.tile_width==INT_MAX && u.tile_length==INT_MAX &&
            u.tiff_samples==1 && u.tiff_bps==14 && u.data_size>0 && u.data_offset>=0 &&
            uint64_t(u.data_offset)<length && uint64_t(u.data_size)<=length-u.data_offset) {
            input=bytes;
            limit=size_t(u.data_offset+u.data_size);
            load_raw=static_cast<void (LibRaw::*)()>(&FrameReader::loadHorizontal);
        }
        const int result=unpack();
        load_raw=standard;
        return result;
    }
};
