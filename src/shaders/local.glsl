// Recombine the two Laplacian bands. Each reduction keeps positive gain
// on small differences even at the minimum setting.
uniform sampler2D pyramid;
uniform vec3 strength;
uniform float pixelScale;
void main() {
    vec3 c=current();
    float y=max(yOf(c),0.);
    float l=log2(y+.012);
    vec4 bands=texelFetch(pyramid,ivec2(gl_FragCoord.xy),0);
    float hi=l-bands.y,mid=bands.y-bands.x;
    float fine=strength.x*(strength.x>0.?.31:.23)*tanh(4.*hi);
    float broad=strength.y*(strength.y>0.?.52:.39)*tanh(2.3*mid);
    c*=exp2(fine*min(1.,sqrt(pixelScale))+broad);
    if(strength.z!=0.){
        float dark=bands.w;
        float air=.90;
        float transmission=clamp(1.-strength.z*.85*dark/air,.41,1.55);
        vec3 recovered=(c-vec3(air))/transmission+vec3(air);
        c=mix(c,recovered,.86-.32*smoothstep(.5,1.,y));
    }
    frag=vec4(max(c,vec3(0.)),1.);
}
