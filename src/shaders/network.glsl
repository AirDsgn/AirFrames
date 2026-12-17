uniform sampler2D clean,structure;
uniform vec3 controls;
void main() {
    vec3 c=ycc(current()), d=ycc(texelFetch(clean,ivec2(gl_FragCoord.xy),0).rgb);
    vec3 dx=neighbor(ivec2(1,0))-neighbor(ivec2(-1,0));
    vec3 dy=neighbor(ivec2(0,1))-neighbor(ivec2(0,-1));
    float edge=length(vec2(yOf(dx),yOf(dy)))/(.07+sqrt(max(0.,c.x)));
    float detail=smoothstep(.06,.45,edge)*controls.y;
    float confidence=texelFetch(structure,ivec2(gl_FragCoord.xy),0).x;
    detail=max(detail,confidence*textureProtection(controls.y));
    vec2 mixAmount=vec2(controls.x*(1.-detail*.85),controls.z*(1.-detail*.25));
    frag=vec4(rgbFromYcc(mix(c,d,mixAmount.xyy)),1.);
}
