// Common exact pixel-area integral. readOne() always returns scene-linear
// RGB. Both interval endpoints are integers in units of 1/outputSize, so
// fractional final rows and columns are covered without repeated samples.
uniform ivec2 firstPixel,stepX,stepY,extent,outputSize;
vec3 integralRGB() {
    ivec2 px=ivec2(gl_FragCoord.xy);
    if(all(equal(extent,outputSize)))return readOne(firstPixel+px.x*stepX+px.y*stepY);
    ivec2 lo=px*extent,hi=lo+extent;
    ivec2 a=lo/outputSize,b=(hi+outputSize-1)/outputSize;
    vec3 sum=vec3(0.);
    for(int j=a.y;j<b.y;++j) {
        float dy=float(min((j+1)*outputSize.y,hi.y)-max(j*outputSize.y,lo.y));
        vec3 row=vec3(0.);
        for(int i=a.x;i<b.x;++i) {
            float dx=float(min((i+1)*outputSize.x,hi.x)-max(i*outputSize.x,lo.x));
            row+=readOne(firstPixel+i*stepX+j*stepY)*dx;
        }
        sum+=row*dy;
    }
    return sum/(float(extent.x)*float(extent.y));
}
