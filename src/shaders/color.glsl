uniform sampler2D lut;
uniform vec4 bands[8]; // H,S,L, gray mix
uniform vec3 grades[4]; // H turns, saturation, luminance
uniform vec3 primaryShift, primarySat;
uniform float shade;
uniform vec4 chroma; // vibrance, saturation, balance, blending
#ifdef CHROMA_ONLY
const bool monochrome=false, curvesOn=false, mixOn=false, gradeOn=false, calibrationOn=false;
#else
uniform bool monochrome, curvesOn, mixOn, gradeOn, calibrationOn;
#endif
const float centres[9]=float[9](0.,30.,60.,120.,180.,240.,275.,320.,360.);
vec3 hueRGB(float h) {
    return clamp(abs(fract(h+vec3(0.,2./3.,1./3.))*6.-3.)-1.,0.,1.);
}
float hue(vec3 rgb,float delta,float peak) {
    if(delta<1.e-6) return 0.;
    if(peak==rgb.r) return fract((rgb.g-rgb.b)/(delta*6.));
    if(peak==rgb.g) return fract((rgb.b-rgb.r)/(delta*6.)+1./3.);
    return fract((rgb.r-rgb.g)/(delta*6.)+2./3.);
}
vec4 lookup(float value){ return sampleAt(lut,vec2((sat(value)*1023.+.5)/1024.,.5)); }
vec3 grade(vec3 a) {
    vec3 tint=hueRGB(a.x);
    return (tint-yOf(tint))*a.y;
}
vec3 colorRGB(vec3 pixel) {
    vec3 c=max(pixel,vec3(0.));
    if(calibrationOn) {
        vec3 p=min3(c)*vec3(1.);
        vec3 t=c-p;
        vec3 cal=p;
        for(int k=0;k<3;k++) {
            vec3 dir=hueRGB(float(k)/3.+primaryShift[k]/9.);
            dir=mix(vec3(yOf(dir)),dir,1.+primarySat[k]);
            cal+=t[k]*dir;
        }
        cal.g*=exp2(-shade*.46*(1.-smoothstep(0.,.3,yOf(cal))));
        c=max(cal,vec3(0.));
    }
    vec3 encoded=toSRGB(c);
    float peak=max3(encoded),low=min3(encoded),diff=peak-low;
    float h=hue(encoded,diff,peak);
    float sat0=diff/max(.00001,peak);
    vec4 adj=vec4(0.);
    if(mixOn) {
        float a=h*360.;
        for(int i=0;i<8;i++) {
            if(a>=centres[i] && a<centres[i+1]) {
                float t=smoothstep(centres[i],centres[i+1],a);
                adj=mix(bands[i],bands[(i+1)%8],t);
            }
        }
    }
    if(monochrome) {
        float lum=yOf(c);
        float shift=adj.w*smoothstep(0.,.62,sat0)*2.25;
        c=vec3(lum*exp2(shift));
    } else if(mixOn||chroma.x!=0.||chroma.y!=0.) {
        float l=.5*(peak+low);
        float satHSL=diff/max(1.e-6,1.-abs(2.*l-1.));
        float skin=1.-smoothstep(.024,.115,abs(fract(h-.075+.5)-.5));
        float vibrance=chroma.x*1.82*(1.-sat(sat0))*(1.-.78*skin);
        float s=sat(satHSL*max(0.,1.+adj.y)*max(0.,1.+vibrance));
        l=sat(l+adj.z*min(l,1.-l)*smoothstep(0.,.42,sat0)*.88);
        float d=(1.-abs(2.*l-1.))*s;
        vec3 rgb=vec3(l)+d*(hueRGB(h+adj.x*.112)-.5);
        float gray=yOf(rgb);
        c=fromSRGB(max(vec3(0.),mix(vec3(gray),rgb,1.+chroma.y)));
    }
    if(curvesOn) {
        vec3 q=toSRGB(c);
        vec3 m=vec3(lookup(q.r).x,lookup(q.g).x,lookup(q.b).x);
        c=fromSRGB(vec3(lookup(m.r).y,lookup(m.g).z,lookup(m.b).w));
    }
    if(gradeOn) {
        float l=sat(toSRGB(vec3(max(yOf(c),0.))).x);
        float u=sat(l+chroma.z*.30);
        float blend=mix(.09,.60,chroma.w);
        float dark=1.-smoothstep(.29-blend,.29+blend,u);
        float light=smoothstep(.73-blend,.73+blend,u);
        float mid=max(0.,1.-dark-light);
        vec3 tint=dark*grade(grades[0])+mid*grade(grades[1])+light*grade(grades[2])+grade(grades[3]);
        float gain=dark*grades[0].z+mid*grades[1].z+light*grades[2].z+grades[3].z;
        vec3 q=toSRGB(c)*exp2(.81*gain);
        c=fromSRGB(max(q+tint*(.08+.76*l*(1.-l)),vec3(0.)));
    }
    return max(c,vec3(0.));
}
#ifndef COMBINE
void main() {frag=vec4(colorRGB(current()),1.);}
#endif
