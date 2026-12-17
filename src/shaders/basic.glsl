// No spatial operator between white balance, tone and colour. Both stages
// share a highp vec3 instead of writing and reading another full-frame FBO.
#define COMBINE
#define CHROMA_ONLY
#include <tone>
#include <color>
void main() {frag=vec4(colorRGB(toneRGB(current())),1.);}
