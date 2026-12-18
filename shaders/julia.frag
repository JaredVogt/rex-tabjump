// A Julia set whose constant c = r·e^(iθ) walks around a circle, so the
// shape keeps folding into new ones.
//
// Background shaders follow Shadertoy's conventions: define mainImage, and
// read iResolution (pixels), iTime (seconds) and iFrame. The page supplies
// the #version line, the precision and the uniforms; anything that runs on
// shadertoy.com without textures or sound runs here.

const int MAX_ITER = 200;
const float RADIUS = 0.7885; // r: how far c sits from the origin
const float SPEED = 0.15;    // radians of θ per second
const float ZOOM = 1.5;      // half the height of the view, in the complex plane

// Cosine palette: a + b·cos(2π(c·t + d)).
vec3 palette(float t) {
  return 0.5 + 0.5 * cos(6.28318 * (t + vec3(0.0, 0.33, 0.67)));
}

void mainImage(out vec4 color, in vec2 pixel) {
  // z starts at this pixel's place in the plane, centred, square pixels.
  vec2 z = (2.0 * pixel - iResolution.xy) / iResolution.y * ZOOM;
  float theta = iTime * SPEED;
  vec2 c = RADIUS * vec2(cos(theta), sin(theta));

  int n = 0;
  for (int i = 0; i < MAX_ITER; i++) {
    if (dot(z, z) > 64.0) break;
    z = vec2(z.x * z.x - z.y * z.y, 2.0 * z.x * z.y) + c;
    n++;
  }
  if (n == MAX_ITER) {
    color = vec4(0.0, 0.0, 0.0, 1.0); // never escaped: inside the set
    return;
  }
  // Smooth iteration count, so the bands blend instead of stepping.
  float mu = float(n) + 1.0 - log2(log(length(z)));
  color = vec4(palette(mu * 0.035), 1.0);
}
