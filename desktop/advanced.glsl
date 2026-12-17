// No spatial filter at this boundary. Keep the tone, curves, mixer and
// grading calculation in the same highp register rather than another FBO.
#define COMBINE
#include <tone>
#include <color>
void main() {frag=vec4(colorRGB(toneRGB(current())),1.);}
