uniform mat3 adaptation, lensMap;
uniform vec4 light; // EV, contrast, highlights, shadows
uniform vec4 ends;  // whites, blacks, optical vignette, midpoint
uniform bool scene;
vec3 toneRGB(vec3 pixel) {
    vec3 c=adaptation*pixel*exp2(light.x);
    if(ends.z!=0.) {
        vec2 q=(lensMap*vec3(globalUV(vec2(0.)),1.)).xy-.5;
        c*=exp2(ends.z*1.6*smoothstep(ends.w*.42,.74,length(q)));
    }
    float y=max(yOf(c),1.e-7);
    float response=y;
    // Compose the curves in log exposure. All three derivatives are positive
    // even with every slider at its extreme. Adding parallel corrections can
    // otherwise invert an interval near middle grey.
    if(light.y!=0.||light.w!=0.||ends.y!=0.){
        float l=log2(y/.18);
        float lc=l+light.y*1.10*tanh(l*.72);
        float ls=lc+light.w*1.45*(1.-smoothstep(-4.,1.35,lc));
        float lb=ls+ends.y*2.05*(1.-smoothstep(-8.,-1.05,ls));
        response*=exp2(lb-l);
    }
    if(light.z!=0.) {
        float upper=log2(1.+max(response-.18,0.)/.54);
        float high=light.z<0.?-.81*upper*(-light.z):light.z*min(upper,.98);
        response*=exp2(high);
    }
    if(ends.x!=0.) {
        float whites=ends.x<0.?-.92*log2(1.+max(response-.38,0.)/.49)*(-ends.x)
                              :ends.x*1.24*smoothstep(.21,1.2,response);
        response*=exp2(whites);
    }
    c*=response/y;
    // The knee is a property of the exposure curve, never a per-pixel switch.
    // Ease it in for positive edits on display-referred images.
    float headroom=max(0.,light.x)+max(0.,light.y)+abs(light.z)+abs(ends.x)+max(0.,ends.z);
    float k=scene?.135:.085*smoothstep(0.,.3,headroom);
    if(k>0.000001) {
        float knee=1.-k;
        float shoulder=response<=knee?response:1.-k*exp(-(response-knee)/k);
        c*=shoulder/max(response,1.e-7);
        float peak=max3(c);
        if(peak>1.) {
            float f=sat((1.-shoulder)/max(.00001,peak-shoulder));
            c=mix(vec3(shoulder),c,f);
        }
    }
    return max(c,vec3(0.));
}
#ifndef COMBINE
void main() {frag=vec4(toneRGB(current()),1.);}
#endif
