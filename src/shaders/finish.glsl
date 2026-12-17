uniform vec4 edge;
uniform vec2 protection;
uniform vec3 film;
uniform vec2 pixels;
float hash(ivec2 p) {
    uvec2 v=uvec2(p);
    uint n=(v.x*1597334677u)^(v.y*3812015801u);
    n^=n>>16u; n*=0x7feb352du; n^=n>>15u; n*=0x846ca68bu; n^=n>>16u;
    return float(n)*(1./4294967296.)-.5;
}
float grainNoise(vec2 q) {
    ivec2 a=ivec2(floor(q)); vec2 f=fract(q); f=f*f*(3.-2.*f);
    float g=mix(mix(hash(a),hash(a+ivec2(1,0)),f.x),mix(hash(a+ivec2(0,1)),hash(a+ivec2(1)),f.x),f.y);
    return g;
}
void main(){
    vec3 c=current();
    vec2 p=globalUV(vec2(0.));
    if(edge.x!=0.) {
        float ratio=pixels.x/pixels.y;
        vec2 q=abs(p*2.-1.)*mix(vec2(1.),vec2(max(1.,ratio),max(1.,1./ratio)),sat(edge.z));
        float exponent=mix(2.,7.,sat(-edge.z));
        float distance=pow(pow(q.x,exponent)+pow(q.y,exponent),1./exponent);
        float center=.32+.81*edge.y;
        float blur=.012+edge.w*.71;
        float w=smoothstep(center-blur,center+blur,distance);
        float amount=edge.x*w*(1.-protection.x*smoothstep(.5,1.,yOf(c)));
        if(protection.y==3.) c=mix(c,vec3(step(0.,amount)),abs(amount));
        else if(protection.y==2.) c*=exp2(amount*2.5);
        else c=amount<0.?c*exp2(amount*2.75):mix(c,vec3(1.),amount*.8);
    }
    if(film.x>0.) {
        vec2 q=p*pixels/(max(1.,max(pixels.x,pixels.y)/4400.)*mix(.73,4.8,film.y*film.y));
        float n=grainNoise(q)+mix(.17,.88,film.z)*grainNoise(q*2.23+17.)+.30*grainNoise(q*.59-29.);
        vec3 enc=toSRGB(c);
        float y=sat(yOf(enc));
        enc+=n*film.x*.23*(.21+3.3*y*(1.-y));
        c=fromSRGB(max(enc,vec3(0.)));
    }
    frag=vec4(c,1.);
}
