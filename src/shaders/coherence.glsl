// The normalized separation of eigenvalues measures common orientation.
// Isotropic sensor noise has no persistent preferred gradient direction.
uniform bool vertical;
void main() {
    vec3 g=vec3(0.);
    for(int k=-5;k<=5;++k)
        g+=neighbor(vertical?ivec2(0,k):ivec2(k,0))*(float(6-abs(k))/36.);
    if(!vertical){ frag=vec4(g,1.);return; }
    float trace=g.x+g.y;
    float separation=length(vec2(g.x-g.y,2.*g.z));
    float direction=separation/(trace+.000004);
    float confidence=smoothstep(.275,.655,direction)*smoothstep(.000004,.000040,trace);
    frag=vec4(confidence,trace,direction,1.);
}
