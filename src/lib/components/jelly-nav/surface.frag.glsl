#version 300 es
precision highp float;
precision highp int;

uniform vec2 uSize;
uniform vec3 uDrops[7];
uniform vec4 uDropTraits[7];
uniform vec2 uVelocity;
uniform vec2 uCompression;
uniform vec4 uWalls;
uniform float uOpen;
uniform float uTime;
uniform float uAgitation;
uniform float uAmbientRipple;
uniform float uDark;
uniform float uWarmth;
in vec2 vUv;
out vec4 fragColor;

// Smooth union gives the separating drops a shared surface and a thinning
// neck. On return, their normals merge continuously instead of overlapping.
float joinDrops(float a, float b, float softness) {
	float h = max(softness - abs(a - b), 0.0) / softness;
	return min(a, b) - h * h * softness * 0.25;
}

float surface(vec3 p) {
	float distanceToSurface = 1000.0;
	for (int i = 0; i < 7; i++) {
		vec3 drop = uDrops[i];
		// The main volume sits at the origin. A drop this far inside it cannot show or blend.
		if (uDrops[0].z - length(drop.xy) - drop.z > 18.0) continue;
		vec3 local = p - vec3(drop.xy, 0.0);
		float individuality = smoothstep(0.15, 0.9, uOpen);
		vec4 traits = uDropTraits[i];
		float phase = traits.w * individuality;
		float tilt = traits.z * individuality;
		local.xy = mat2(cos(tilt), -sin(tilt), sin(tilt), cos(tilt)) * local.xy;
		vec2 profile = mix(vec2(1.0), traits.xy, individuality);
		local.xy /= profile;
		local.z *= profile.x * profile.y;
		// A tiny off-center lean bends the highlight differently on every drop.
		local.x += local.z * sin(phase) * 0.10 * individuality;
		float waveTime = uTime * (1.0 + phase * 0.035);
		// Stretch along the smoothed flow, then flatten and spread at contact.
		// Opposing transverse scales keep the apparent volume approximately constant.
		float speed = length(uVelocity);
		vec2 direction = uVelocity / max(speed, 1.0);
		float stretch = 1.0 + min(speed / 2400.0, 0.22) * (1.0 - uOpen);
		float along = dot(local.xy, direction);
		local.xy += direction * along * (1.0 / stretch - 1.0);
		local.z *= stretch;
		vec2 compression = clamp(uCompression, vec2(0.0), vec2(0.45)) * (1.0 - uOpen);
		vec2 scale = vec2(1.0) - compression * 0.45 + compression.yx * 0.5;
		local.xy /= scale;
		local.z *= scale.x * scale.y;
		local.xy -= uVelocity * local.z * 0.00016;
		float ripple = sin(local.x * 0.11 + waveTime * 2.2 + phase)
			* sin(local.y * 0.085 - waveTime * 1.8 + phase * 0.7)
			* sin(local.z * 0.10 + waveTime * 1.4);
		// Broad, slow waves keep the surface alive even after its position settles.
		float swell = sin(local.x * 0.075 + waveTime * 0.85 + phase)
			* cos(local.y * 0.065 - waveTime * 0.65 + phase * 0.4)
			* sin(local.z * 0.055 + waveTime * 0.55);
		float d = length(local) - drop.z + ripple * uAgitation * 1.1
			+ swell * uAmbientRipple * 1.6;
		distanceToSurface = joinDrops(distanceToSurface, d, 15.0);
	}
	// A rounded intersection with the viewport planes gives contact a flat
	// face instead of letting the liquid disappear beyond the screen edge.
	float wall = max(max(uWalls.x - p.x, p.x - uWalls.y), max(uWalls.z - p.y, p.y - uWalls.w));
	return -joinDrops(-distanceToSurface, -wall, 3.0);
}

vec3 normalAt(vec3 p) {
	vec3 n = vec3(0.0);
	// Written out, the six samples became six more copies of surface(), and phones froze while
	// compiling them. A start only known at run time keeps compilers from unrolling the loop.
	for (int i = min(0, int(uSize.x)); i < 6; i++) {
		vec3 axis = vec3(i / 2 == 0, i / 2 == 1, i / 2 == 2) * ((i & 1) == 0 ? 1.0 : -1.0);
		n += axis * surface(p + axis * 0.35);
	}
	return normalize(n);
}

// Small travelling surface slopes bend the reflected window and light strips
// without exaggerating the silhouette. Tangent projection keeps the lighting
// continuous across the shared surface when droplets merge.
vec3 rippledNormal(vec3 p, vec3 normal) {
	// Blend local wave origins across the necks instead of assigning a hard
	// material ID. Highlights remain continuous while drops split and merge.
	vec3 waveOrigin = vec3(0.0);
	float phase = 0.0;
	float totalWeight = 0.0;
	for (int i = 0; i < 7; i++) {
		vec3 center = vec3(uDrops[i].xy, 0.0);
		float gap = abs(length(p - center) - uDrops[i].z);
		float weight = exp(-gap * 0.22);
		waveOrigin += center * weight;
		phase += uDropTraits[i].w * weight;
		totalWeight += weight;
	}
	float individuality = smoothstep(0.15, 0.9, uOpen);
	p -= waveOrigin / max(totalWeight, 0.0001) * individuality;
	phase = phase / max(totalWeight, 0.0001) * individuality;
	vec3 waveA = normalize(vec3(0.8, 0.35, 0.5));
	vec3 waveB = normalize(vec3(-0.3, 0.9, 0.4));
	vec3 waveC = normalize(vec3(0.45, -0.4, 0.8));
	vec3 slope = waveA * cos(dot(p, waveA) * 0.13 - uTime * (0.8 + phase * 0.025) + phase) * 0.20
		+ waveB * cos(dot(p, waveB) * 0.105 + uTime * 0.65 + phase * 1.3) * 0.15
		+ waveC * cos(dot(p, waveC) * 0.18 - uTime * 1.05 + phase * 0.6) * 0.07;
	vec3 tangentSlope = slope - normal * dot(slope, normal);
	float strength = (uAmbientRipple * 0.85 + uAgitation * 0.35)
		* smoothstep(0.1, 0.55, normal.z);
	return normalize(normal - tangentSlope * strength);
}

// A quiet photographic lighting environment: broad window, dark horizon,
// narrow overhead strip. Reflections are evaluated on the 3D liquid normal.
vec3 environment(vec3 ray) {
	float sky = smoothstep(-0.45, 0.7, ray.y);
	vec3 color = mix(vec3(0.035, 0.045, 0.05), vec3(0.48, 0.51, 0.52), sky);
	float windowLight = (1.0 - smoothstep(0.28, 0.34, abs(ray.x + 0.42)))
		* (1.0 - smoothstep(0.30, 0.36, abs(ray.y - 0.55)));
	float strip = exp(-pow((ray.x - 0.5) * 15.0, 2.0)
		- pow((ray.y - 0.12) * 1.8, 2.0));
	float lowerLight = exp(-pow((ray.x - 0.1) * 2.0, 2.0)
		- pow((ray.y + 0.75) * 14.0, 2.0));
	return color + vec3(1.0, 0.99, 0.96) * windowLight * 1.7
		+ vec3(0.94, 0.97, 1.0) * strip * 1.0 + lowerLight * 0.55;
}

// The filmic curve and sRGB encoding below are adapted from three.js r185, which
// drew this shader before. Its constants keep the water's colors the same.
// Copyright 2010-2026 three.js authors, MIT License:
// https://github.com/mrdoob/three.js/blob/r185/LICENSE
vec3 acesFilmic(vec3 color) {
	// Matrix columns are transposed from the published ACES fit.
	const mat3 toAces = mat3(
		0.59719, 0.07600, 0.02840,
		0.35458, 0.90834, 0.13383,
		0.04823, 0.01566, 0.83777
	);
	const mat3 fromAces = mat3(
		1.60475, -0.10208, -0.00327,
		-0.53108, 1.10813, -0.07276,
		-0.07367, -0.00605, 1.07602
	);
	color = toAces * (color / 0.6);
	vec3 a = color * (color + 0.0245786) - 0.000090537;
	vec3 b = color * (0.983729 * color + 0.4329510) + 0.238081;
	return clamp(fromAces * (a / b), 0.0, 1.0);
}

vec3 linearToSrgb(vec3 color) {
	vec3 curve = pow(color, vec3(0.41666)) * 1.055 - vec3(0.055);
	return mix(curve, color * 12.92, vec3(lessThanEqual(color, vec3(0.0031308))));
}

void main() {
	vec2 xy = (vUv - 0.5) * uSize;
	// Reject empty pixels before the ray march; the canvas is cropped to the
	// orbit, so mobile GPUs never ray-march the entire page.
	float nearest = 1000.0;
	for (int i = 0; i < 7; i++) {
		nearest = min(nearest, length(xy - uDrops[i].xy) - uDrops[i].z);
	}
	if (nearest > 28.0) discard;

	vec3 ray = vec3(0.0, 0.0, -1.0);
	vec3 origin = vec3(xy, 90.0);
	float travel = 0.0;
	float d = 0.0;
	vec3 p = origin;
	for (int i = 0; i < 48; i++) {
		p = origin + ray * travel;
		d = surface(p);
		if (d < 0.18 || travel > 155.0) break;
		travel += max(d * 0.8, 0.15);
	}
	if (d > 0.5 || travel > 155.0) discard;

	vec3 normal = normalAt(p);
	vec3 lightNormal = rippledNormal(p, normal);
	float facing = clamp(dot(normal, -ray), 0.0, 1.0);
	// Water's index of refraction is 1.333; the reflection grows at grazing
	// angles while the center remains transparent to the page below.
	float fresnel = 0.0204 + 0.9796 * pow(1.0 - facing, 5.0);
	vec3 reflection = environment(reflect(ray, lightNormal));
	vec3 transmission = environment(refract(ray, lightNormal, 1.0 / 1.333));
	float rim = pow(1.0 - facing, 2.5);
	vec3 lightDirection = normalize(vec3(-0.55, 0.75, 1.0));
	float specular = pow(max(dot(lightNormal, normalize(lightDirection - ray)), 0.0), 110.0);
	vec3 color = mix(transmission, reflection, 0.56 + fresnel * 0.44);
	color += vec3(specular * 1.1);
	// Subtle amber at golden hour, silver-blue at night.
	color *= vec3(1.0 + uWarmth * 0.10, 1.0 + uWarmth * 0.025, 1.0 - uWarmth * 0.10);
	color = mix(color, color * vec3(0.96, 0.99, 1.0), 0.2);
	float reflectedLight = smoothstep(0.6, 1.6, max(reflection.r, max(reflection.g, reflection.b)));
	float alpha = clamp(0.20 + rim * 0.57 + specular * 0.48 + reflectedLight * 0.5 + uDark * 0.04, 0.0, 0.92);
	fragColor = vec4(linearToSrgb(acesFilmic(color)), alpha);
}
