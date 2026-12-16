struct Light {
    projection: mat4x4f,
    positionGain: vec4f,
    directionCone: vec4f,
    halfWidthArea: vec4f,
    halfHeightRange2: vec4f,
    rgb: vec4f,
    codeA: vec4f,
    codeB: vec4f,
}
struct Scene {
    camera: mat4x4f,
    eyeExposure: vec4f,
    lights: array<Light, 3>,
    albedo: array<vec4f, 6>,
    display: array<vec4f, 6>,
}
@group(0) @binding(0) var<uniform> scene: Scene;
fn decode(rows: array<vec4f, 6>, a: vec3f, b: vec3f) -> vec3f {
    return vec3f(dot(rows[0].xyz,a)+dot(rows[1].xyz,b),
                 dot(rows[2].xyz,a)+dot(rows[3].xyz,b),
                 dot(rows[4].xyz,a)+dot(rows[5].xyz,b));
}
fn srgb(x: vec3f) -> vec3f {
    let v = clamp(x,vec3f(0),vec3f(1));
    return select(1.055 * pow(v,vec3f(1.0/2.4)) - 0.055,12.92*v,v <= vec3f(0.0031308));
}
