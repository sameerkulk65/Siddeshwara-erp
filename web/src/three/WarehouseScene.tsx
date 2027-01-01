// A small animated 3D map of the warehouse network: buildings, stock stacks and trucks on the routes between them.
import { useEffect, useRef } from 'react';
import * as THREE from 'three';

export interface Site { name: string; note?: string; /** 0 to 1: how tall the carton stack is. */ level: number; /** Vehicle types parked here. */ fleet?: string[] }

const SPOTS: [number, number][] = [[0.4, -4.2], [-4.9, 2.3], [5.1, 2.3]];
/** Lays out any number of sites: the first three keep their map-like places, the rest sit on a ring. */
const spot = (i: number, n: number): [number, number] => (n <= 3 ? SPOTS[i] : [Math.cos((i / n) * Math.PI * 2) * 6.2, Math.sin((i / n) * Math.PI * 2) * 5]);

export default function WarehouseScene({ sites, distance = 17, shift = 0, className = '' }: { sites: Site[]; distance?: number; shift?: number; className?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const key = JSON.stringify(sites);

  useEffect(() => {
    const el = host.current!;
    const list: Site[] = JSON.parse(key);
    let renderer: THREE.WebGLRenderer;
    try { renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true }); }
    catch { return; } // No WebGL: the gradient behind the scene is the fallback.
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFShadowMap;
    renderer.domElement.setAttribute('aria-hidden', 'true');
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.1, 100);
    scene.add(new THREE.HemisphereLight(0xbfd4ff, 0x1a1f3d, 1.5));
    const sun = new THREE.DirectionalLight(0xffe2b0, 2.4);
    sun.position.set(8, 14, 6);
    sun.castShadow = true;
    sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -12, right: 12, top: 12, bottom: -12 });
    scene.add(sun);

    const mat = (color: number, extra: THREE.MeshStandardMaterialParameters = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.75, flatShading: true, ...extra });
    const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = scene) => {
      const m = new THREE.Mesh(geometry, material);
      m.position.set(x, y, z);
      m.castShadow = m.receiveShadow = true;
      parent.add(m);
      return m;
    };

    const ground = mesh(new THREE.CylinderGeometry(9.5, 10, 0.4, 6), mat(0x1b2248), 0, -0.45, 0);
    ground.castShadow = false;
    const grid = new THREE.GridHelper(14, 14, 0x3b4687, 0x2a3266);
    grid.position.y = -0.23;
    scene.add(grid);

    const cartonColors = [0xd99a4e, 0xc8853c, 0xe8b063];
    const box = new THREE.BoxGeometry(0.46, 0.4, 0.46);
    const tape = new THREE.BoxGeometry(0.47, 0.02, 0.1);
    const cartons: { object: THREE.Object3D; y: number; delay: number }[] = [];
    const labels: { node: HTMLDivElement; at: THREE.Vector3 }[] = [];
    const beacons: THREE.Mesh[] = [];

    list.forEach((site, i) => {
      const [x, z] = spot(i, list.length);
      const g = new THREE.Group();
      g.position.set(x, 0, z);
      scene.add(g);
      mesh(new THREE.CylinderGeometry(2.3, 2.45, 0.24, 6), mat(0x2f3a75), 0, -0.12, 0, g);
      // Warehouse building with a saffron gable roof and shutter doors.
      mesh(new THREE.BoxGeometry(2.1, 1.05, 1.35), mat(0xe9ecf7), -0.35, 0.52, -0.75, g);
      const gable = new THREE.Shape([new THREE.Vector2(-0.78, 0), new THREE.Vector2(0.78, 0), new THREE.Vector2(0, 0.55)]);
      const roof = mesh(new THREE.ExtrudeGeometry(gable, { depth: 2.25, bevelEnabled: false }), mat(0xf59e0b), -1.475, 1.05, -0.75, g);
      roof.rotation.y = Math.PI / 2;
      for (const dx of [-0.85, 0.05]) mesh(new THREE.BoxGeometry(0.55, 0.65, 0.04), mat(0x44509a), dx, 0.33, -0.06, g);
      // Stock stack: more stock, more cartons.
      const count = site.level <= 0 ? 0 : Math.max(2, Math.round(site.level * 18));
      for (let c = 0; c < count; c++) {
        const carton = new THREE.Group();
        const layer = Math.floor(c / 6);
        const y = 0.2 + layer * 0.41;
        carton.position.set(-0.5 + (c % 3) * 0.5, y, 0.55 + Math.floor((c % 6) / 3) * 0.5);
        carton.rotation.y = ((c * 37) % 9 - 4) * 0.012;
        mesh(box, mat(cartonColors[(c + i) % 3]), 0, 0, 0, carton);
        mesh(tape, mat(0xf6e2bd), 0, 0.205, 0, carton);
        g.add(carton);
        cartons.push({ object: carton, y, delay: 0.25 + i * 0.2 + c * 0.055 });
      }
      const beacon = mesh(new THREE.OctahedronGeometry(0.22), mat(0xfbbf24, { emissive: 0xf59e0b, emissiveIntensity: 0.8 }), -0.35, 2.35, -0.75, g);
      beacon.castShadow = false;
      beacons.push(beacon);

      const node = document.createElement('div');
      node.className = 'scene-label';
      const title = document.createElement('strong');
      title.textContent = site.name;
      node.appendChild(title);
      if (site.note) { const s = document.createElement('span'); s.textContent = site.note; node.appendChild(s); }
      el.appendChild(node);
      labels.push({ node, at: new THREE.Vector3(x - 0.35, 3.1, z - 0.75) });
    });

    // Vehicles face +z, which is the direction they travel.
    const paint = (color: number) => mat(color);
    const vehicle = (type: string) => {
      const v = new THREE.Group();
      const part = (w: number, h: number, d: number, color: number, x: number, y: number, z: number) => mesh(new THREE.BoxGeometry(w, h, d), paint(color), x, y, z, v);
      const wheel = (x: number, z: number, r = 0.13) => {
        const tyre = mesh(new THREE.CylinderGeometry(r, r, 0.1, 12), paint(0x11142e), x, r, z, v);
        tyre.rotation.z = Math.PI / 2;
        mesh(new THREE.CylinderGeometry(r * 0.45, r * 0.45, 0.12, 8), paint(0xcbd5e1), 0, 0, 0, tyre);
      };
      const lamps = (z: number, y: number, x = 0.18) => { for (const side of [-x, x]) part(0.08, 0.06, 0.03, 0xfff3b0, side, y, z); };
      if (type === 'LORRY') {
        part(0.5, 0.1, 1.55, 0x1f2547, 0, 0.22, 0);
        part(0.62, 0.52, 0.42, 0xdc2626, 0, 0.53, 0.56); // cab
        part(0.52, 0.2, 0.03, 0x7dd3fc, 0, 0.64, 0.775); // windscreen
        part(0.66, 0.08, 0.46, 0xf59e0b, 0, 0.83, 0.56);
        part(0.66, 0.3, 1.05, 0xf59e0b, 0, 0.42, -0.25); // load body
        part(0.6, 0.3, 0.99, 0x15803d, 0, 0.72, -0.25); // tarpaulin
        for (const z of [-0.55, -0.25, 0.05]) part(0.62, 0.32, 0.03, 0xfde68a, 0, 0.72, z); // ropes
        for (const x of [-0.31, 0.31]) for (const z of [-0.6, -0.28, 0.52]) wheel(x, z);
        lamps(0.79, 0.4);
      } else if (type === 'THREE_WHEELER') {
        part(0.4, 0.42, 0.3, 0x16a34a, 0, 0.4, 0.22);
        part(0.44, 0.07, 0.36, 0xfacc15, 0, 0.65, 0.22);
        part(0.32, 0.17, 0.03, 0x7dd3fc, 0, 0.49, 0.38);
        part(0.46, 0.25, 0.46, 0xfacc15, 0, 0.35, -0.18);
        wheel(0, 0.4, 0.1); wheel(-0.23, -0.24, 0.1); wheel(0.23, -0.24, 0.1);
        lamps(0.39, 0.3, 0.1);
      } else if (type === 'TWO_WHEELER') {
        part(0.1, 0.14, 0.4, 0x2563eb, 0, 0.25, 0);
        part(0.28, 0.04, 0.04, 0x11142e, 0, 0.42, 0.18);
        part(0.22, 0.18, 0.18, 0xd99a4e, 0, 0.42, -0.18);
        wheel(0, 0.24, 0.12); wheel(0, -0.24, 0.12);
      } else {
        // Mini truck, tempo and pickup share a shape and differ in colour.
        const color = type === 'TEMPO' ? 0x2563eb : type === 'PICKUP' ? 0x7c3aed : 0xf8fafc;
        part(0.46, 0.08, 1.05, 0x1f2547, 0, 0.2, 0);
        part(0.52, 0.42, 0.34, color, 0, 0.45, 0.35);
        part(0.44, 0.17, 0.03, 0x7dd3fc, 0, 0.53, 0.53);
        part(0.56, 0.17, 0.66, color, 0, 0.33, -0.2);
        part(0.4, 0.2, 0.46, 0xd99a4e, 0, 0.5, -0.2); // load
        for (const x of [-0.26, 0.26]) for (const z of [-0.34, 0.35]) wheel(x, z, 0.12);
        lamps(0.53, 0.34, 0.16);
      }
      return v;
    };

    // Each warehouse's own vehicles stand beside it.
    list.forEach((site, i) => {
      const [x, z] = spot(i, list.length);
      (site.fleet ?? []).slice(0, 3).forEach((type, k) => {
        const parked = vehicle(type);
        parked.position.set(x + 1.45, 0, z - 1.0 + k * 0.85);
        parked.rotation.y = Math.PI / 2;
        scene.add(parked);
      });
    });

    // Routes between neighbouring sites, with traffic on each.
    const traffic = ['LORRY', 'MINI_TRUCK', 'TEMPO', 'LORRY', 'THREE_WHEELER', 'PICKUP'];
    const trucks: { object: THREE.Group; curve: THREE.QuadraticBezierCurve3; offset: number }[] = [];
    const routes = list.length < 2 ? 0 : list.length === 2 ? 1 : list.length;
    for (let i = 0; i < routes; i++) {
      const [ax, az] = spot(i, list.length), [bx, bz] = spot((i + 1) % list.length, list.length);
      const a = new THREE.Vector3(ax, 0, az), b = new THREE.Vector3(bx, 0, bz);
      const dir = b.clone().sub(a).normalize();
      a.addScaledVector(dir, 2.1); b.addScaledVector(dir, -2.1);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      mid.addScaledVector(mid.clone().setY(0).normalize(), 1.4);
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      const road = mesh(new THREE.TubeGeometry(curve, 40, 0.34, 8), mat(0x4a559c), 0, -0.22, 0);
      road.scale.y = 0.2;
      road.castShadow = false;
      for (let k = 0; k < 2; k++) {
        const moving = vehicle(traffic[(i * 2 + k) % traffic.length]);
        scene.add(moving);
        trucks.push({ object: moving, curve, offset: i / routes + k / 2 });
      }
    }

    const dust = new Float32Array(360).map((_, i) => (i % 3 === 1 ? (i * 7.31) % 6 : ((i * 13.7) % 22) - 11));
    const dustGeometry = new THREE.BufferGeometry();
    dustGeometry.setAttribute('position', new THREE.BufferAttribute(dust, 3));
    const particles = new THREE.Points(dustGeometry, new THREE.PointsMaterial({ color: 0x9fb0ff, size: 0.05, transparent: true, opacity: 0.6 }));
    scene.add(particles);

    const pointer = { x: 0, y: 0 }, eased = { x: 0, y: 0 };
    const onMove = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      pointer.x = THREE.MathUtils.clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
      pointer.y = THREE.MathUtils.clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1);
    };
    window.addEventListener('pointermove', onMove);

    let width = 1, height = 1;
    const point = new THREE.Vector3();
    const draw = (t: number) => {
      eased.x += (pointer.x - eased.x) * 0.05;
      eased.y += (pointer.y - eased.y) * 0.05;
      // Narrow panels move the camera back so every site stays in view.
      const d = distance * Math.max(1, 1.35 / camera.aspect);
      const angle = Math.sin(t * 0.16) * 0.16 + eased.x * 0.12;
      camera.position.set(Math.sin(angle) * d, d * (0.68 - eased.y * 0.06), Math.cos(angle) * d);
      camera.lookAt(0, 0.6, 0);
      for (const c of cartons) {
        const p = still ? 1 : THREE.MathUtils.clamp((t - c.delay) / 0.6, 0, 1);
        c.object.visible = p > 0;
        // Drop in and settle with a small bounce.
        const bounce = p < 0.7 ? 1 - (p / 0.7) ** 2 : Math.sin(((p - 0.7) / 0.3) * Math.PI) * 0.04;
        c.object.position.y = c.y + bounce * 3;
      }
      beacons.forEach((b, i) => { b.position.y = 2.35 + Math.sin(t * 1.8 + i * 2) * 0.14; b.rotation.y = t * 1.2; });
      for (const truck of trucks) {
        const u = (t * 0.075 + truck.offset) % 1;
        truck.curve.getPointAt(u, truck.object.position);
        truck.object.lookAt(point.copy(truck.object.position).add(truck.curve.getTangentAt(u)));
        const fade = Math.min(1, u * 12, (1 - u) * 12);
        truck.object.scale.setScalar(Math.max(0.01, fade * 1.1));
      }
      particles.rotation.y = t * 0.02;
      renderer.render(scene, camera);
      for (const l of labels) {
        point.copy(l.at).project(camera);
        l.node.style.transform = `translate(-50%, -100%) translate(${((point.x + 1) / 2) * width}px, ${((1 - point.y) / 2) * height}px)`;
      }
    };

    const resize = () => {
      width = el.clientWidth || 1; height = el.clientHeight || 1;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      // `shift` slides the picture sideways to leave room for a panel laid over it.
      camera.setViewOffset(width, height, width > 900 ? width * shift : 0, 0, width, height);
      camera.updateProjectionMatrix();
      if (still) draw(2);
    };
    const observer = new ResizeObserver(resize);
    observer.observe(el);
    resize();

    let frame = 0, visible = true;
    const start = performance.now();
    const loop = () => {
      frame = requestAnimationFrame(loop);
      if (visible && !document.hidden) draw((performance.now() - start) / 1000);
    };
    const seen = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; });
    seen.observe(el);
    if (!still) loop();

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      seen.disconnect();
      window.removeEventListener('pointermove', onMove);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose();
        for (const material of [m.material].flat()) material?.dispose();
      });
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      labels.forEach((l) => l.node.remove());
    };
  }, [key, distance, shift]);

  return <div ref={host} className={`relative overflow-hidden ${className}`} />;
}
