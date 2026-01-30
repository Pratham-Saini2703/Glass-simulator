const { useState, useEffect, useRef, useMemo } = React;

// Glass ke types
const GLASS_PROPERTIES = {
    normal: { name: 'Normal Float', elasticModulus: 70, fractureLimit: 50, color: '#9ff3c9' },
    tempered: { name: 'Tempered', elasticModulus: 70, fractureLimit: 200, color: '#66eaa0' },
    laminated: { name: 'Laminated', elasticModulus: 75, fractureLimit: 120, color: '#00e676' }
};

const App = () => {
    const containerRef = useRef();
    const sceneRef = useRef({ 
        scene: null, camera: null, renderer: null, 
        glass: null, cracks: [], mesh: null, 
        originalVertices: [] 
    });

    //condition of the  simulation
    const [params, setParams] = useState({
        force: 0,
        thickness: 6,
        width: 1000,
        length: 1000,
        type: 'normal',
        impactType: 'point'
    });

    const [results, setResults] = useState({
        stress: 0,
        deflection: 0,
        status: 'SAFE', // SAFE, BENDING, CRACKING, SHATTERED
        crackProgress: 0
    });

    // Formula physics based
    const calculatePhysics = () => {
        const config = GLASS_PROPERTIES[params.type];
        const area = (params.width * params.length) / 1000000; // m^2
        const t_m = params.thickness / 1000; // mm to m
        const w_m = params.width / 1000;
        const l_m = params.length / 1000;

        // Stress = F / A (simplified for bending)
        // For a plate supported on edges: Sigma = 0.75 * F / t^2
        const stress = (0.75 * params.force) / Math.pow(t_m, 2) / 1000000; // MPa

        // Deflection (Euler-Bernoulli approximation)
        // delta = (F * L^3) / (16 * E * w * t^3)
        const E_pa = config.elasticModulus * 1e9;
        const deflection = (params.force * Math.pow(l_m, 3)) / (16 * E_pa * w_m * Math.pow(t_m, 3)) * 1000; // mm

        let status = 'SAFE';
        if (stress > config.fractureLimit * 1.5) status = 'SHATTERED';
        else if (stress > config.fractureLimit) status = 'CRACKING';
        else if (deflection > 1) status = 'BENDING';

        return { stress, deflection, status };
    };

    // breaking point generation
    const generateCracks = (impactPoint, intensity) => {
        const crackLines = [];
        const numRadials = params.type === 'tempered' ? 40 : 12;
        const reach = (intensity / 100) * 5;

        for (let i = 0; i < numRadials; i++) {
            const angle = (i / numRadials) * Math.PI * 2 + (Math.random() * 0.2);
            const length = reach * (0.5 + Math.random() * 0.5);
            
            const points = [impactPoint.clone()];
            let currentPoint = impactPoint.clone();
            
            // Recursive-style segment growth
            const segments = 5 + Math.floor(Math.random() * 5);
            for (let j = 0; j < segments; j++) {
                const stepX = Math.cos(angle) * (length / segments);
                const stepY = Math.sin(angle) * (length / segments);
                currentPoint = currentPoint.clone().add(new THREE.Vector3(stepX, stepY, 0.01));
                points.push(currentPoint);
            }
            crackLines.push(points);
        }
        return crackLines;
    };

    // --- Three.js Setup & Lifecycle ---
    useEffect(() => {
        const width = containerRef.current.clientWidth;
        const height = containerRef.current.clientHeight;

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 1000);
        camera.position.set(0, -10, 8);
        camera.lookAt(0, 0, 0);

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
        renderer.setSize(width, height);
        renderer.setPixelRatio(window.devicePixelRatio);
        containerRef.current.appendChild(renderer.domElement);

        // Lighting
        const ambientLight = new THREE.AmbientLight(0xffffff, 0.4);
        scene.add(ambientLight);
        const spotLight = new THREE.SpotLight(0xffffff, 0.8);
        spotLight.position.set(5, 5, 10);
        scene.add(spotLight);

        // Glass Geometry
        const geometry = new THREE.PlaneGeometry(6, 6, 32, 32);
        const material = new THREE.MeshPhysicalMaterial({
            color: 0x00e676,
            metalness: 0,
            roughness: 0.1,
            transmission: 0.5,
            thickness: 0.5,
            transparent: true,
            opacity: 0.75,
            emissive: 0x003300,
            emissiveIntensity: 0.12,
            envMapIntensity: 1.2,
            side: THREE.DoubleSide
        });

        const glassMesh = new THREE.Mesh(geometry, material);
        scene.add(glassMesh);

        // Crack Container
        const crackGroup = new THREE.Group();
        scene.add(crackGroup);

        sceneRef.current = { scene, camera, renderer, glass: glassMesh, cracks: crackGroup, originalVertices: [...geometry.attributes.position.array] };

        // Resize handler
        const handleResize = () => {
            const w = containerRef.current.clientWidth;
            const h = containerRef.current.clientHeight;
            renderer.setSize(w, h);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
        };
        window.addEventListener('resize', handleResize);

        // Animation loop
        const animate = () => {
            requestAnimationFrame(animate);
            renderer.render(scene, camera);
            
            // Subtle rotation for "feel"
            glassMesh.rotation.z += 0.001;
            crackGroup.rotation.z += 0.001;
        };
        animate();

        return () => {
            window.removeEventListener('resize', handleResize);
            renderer.dispose();
        };
    }, []);

    // Update Simulation Visuals
    useEffect(() => {
        const phys = calculatePhysics();
        setResults(prev => ({ ...prev, ...phys }));

        const { glass, scene, cracks, originalVertices } = sceneRef.current;
        if (!glass) return;

        // 1. Deform Geometry based on deflection
        const posAttr = glass.geometry.attributes.position;
        for (let i = 0; i < posAttr.count; i++) {
            const x = posAttr.getX(i);
            const y = posAttr.getY(i);
            const dist = Math.sqrt(x*x + y*y);
            // Gaussian-like deformation curve
            const deformation = (phys.deflection / 20) * Math.exp(-(dist * dist) / 4);
            posAttr.setZ(i, -deformation);
        }
        posAttr.needsUpdate = true;

        // 2. Stress Color Feedback
        const config = GLASS_PROPERTIES[params.type];
        const stressRatio = phys.stress / config.fractureLimit;
        let color = new THREE.Color(0x00e676); // Safe (visible green)
        if (stressRatio > 1.2) color = new THREE.Color(0xff4444); // Shattered
        else if (stressRatio > 0.8) color = new THREE.Color(0xffcc44); // Warning
        glass.material.color = color;

        // 3. Crack Logic
        if (phys.status === 'CRACKING' || phys.status === 'SHATTERED') {
            if (cracks.children.length === 0) {
                const impactPoint = new THREE.Vector3(0, 0, 0);
                const crackData = generateCracks(impactPoint, phys.stress);
                
                crackData.forEach(path => {
                    const crackGeom = new THREE.BufferGeometry().setFromPoints(path);
                    const crackMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.8 });
                    const line = new THREE.Line(crackGeom, crackMat);
                    cracks.add(line);
                });
                
                if (phys.status === 'SHATTERED') {
                    gsap.to(glass.material, { opacity: 0.1, duration: 0.5 });
                }
            }
        } else {
            // Reset cracks if force is removed
            while(cracks.children.length > 0) cracks.remove(cracks.children[0]);
            glass.material.opacity = 0.75;
        }

    }, [params]);

    const getStatusColor = (status) => {
        switch(status) {
            case 'SAFE': return 'text-emerald-400';
            case 'BENDING': return 'text-yellow-400';
            case 'CRACKING': return 'text-orange-500';
            case 'SHATTERED': return 'text-red-500';
            default: return 'text-white';
        }
    };

    return (
        <div className="relative w-full h-screen flex flex-col md:flex-row overflow-hidden">
            {/* UI - Controls Left */}
            <div className="z-10 w-full md:w-80 glass-panel p-6 m-4 rounded-2xl shadow-2xl flex flex-col gap-6 overflow-y-auto">
                <header>
                    <h1 className="text-xl font-bold bg-gradient-to-r from-blue-400 to-cyan-300 bg-clip-text text-transparent uppercase tracking-wider">
                        Algorithmic Glass Simulation
                    </h1>
                </header>

                <section className="space-y-4">
                    <div>
                        <label className="flex justify-between text-xs font-semibold uppercase text-gray-400 mb-2">
                            <span>Applied Force</span>
                            <span className="text-blue-400">{params.force} N</span>
                        </label>
                        <input 
                            type="range" min="0" max="5000" step="10" 
                            value={params.force} 
                            onChange={(e) => setParams(p => ({...p, force: Number(e.target.value)}))}
                            className="w-full h-1 bg-gray-700 rounded-lg appearance-none cursor-pointer"
                        />
                    </div>

                    <div>
                        <label className="flex justify-between text-xs font-semibold uppercase text-gray-400 mb-2">
                            <span>Thickness (mm)</span>
                            <span className="text-blue-400">{params.thickness} mm</span>
                        </label>
                        <input 
                            type="range" min="2" max="25" step="1" 
                            value={params.thickness} 
                            onChange={(e) => setParams(p => ({...p, thickness: Number(e.target.value)}))}
                            className="w-full h-1 bg-gray-700 rounded-lg appearance-none cursor-pointer"
                        />
                    </div>

                    <div className="grid grid-cols-2 gap-4">
                        <div className="space-y-2">
                            <label className="text-xs font-semibold uppercase text-gray-400">Glass Type</label>
                            <select 
                                className="w-full bg-gray-800 border border-gray-700 rounded-lg p-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                                value={params.type}
                                onChange={(e) => setParams(p => ({...p, type: e.target.value}))}
                            >
                                <option value="normal">Normal Float</option>
                                <option value="tempered">Tempered</option>
                                <option value="laminated">Laminated</option>
                            </select>
                        </div>
                        <div className="space-y-2">
                            <label className="text-xs font-semibold uppercase text-gray-400">Impact</label>
                            <select 
                                className="w-full bg-gray-800 border border-gray-700 rounded-lg p-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
                                value={params.impactType}
                                onChange={(e) => setParams(p => ({...p, impactType: e.target.value}))}
                            >
                                <option value="point">Point Load</option>
                                <option value="distributed">Distributed</option>
                            </select>
                        </div>
                    </div>
                </section>

                <hr className="border-gray-800" />

                <section className="space-y-3">
                    <h3 className="text-xs font-bold uppercase text-gray-500 tracking-widest">Real-time Analytics</h3>
                    <div className="flex justify-between items-center p-3 rounded-lg bg-black/40">
                        <span className="text-xs text-gray-400">Current Stress</span>
                        <span className="font-mono text-blue-300">{results.stress.toFixed(2)} MPa</span>
                    </div>
                    <div className="flex justify-between items-center p-3 rounded-lg bg-black/40">
                        <span className="text-xs text-gray-400">Deflection</span>
                        <span className="font-mono text-blue-300">{results.deflection.toFixed(3)} mm</span>
                    </div>
                    <div className="flex justify-between items-center p-3 rounded-lg bg-black/40">
                        <span className="text-xs text-gray-400">Safety Status</span>
                        <span className={`font-mono font-bold ${getStatusColor(results.status)}`}>{results.status}</span>
                    </div>
                </section>

                <button 
                    onClick={() => setParams(p => ({...p, force: 0}))}
                    className="mt-auto py-3 bg-blue-600/20 hover:bg-blue-600/40 border border-blue-500/50 rounded-xl transition-all font-semibold text-sm uppercase tracking-widest"
                >
                    Reset Stress
                </button>
            </div>

            {/* Canvas Main View */}
            <div ref={containerRef} className="flex-1 relative cursor-crosshair">
                <div className="absolute top-8 left-1/2 -translate-x-1/2 text-center pointer-events-none">
                    <div className="stats-badge px-4 py-1 bg-black/60 rounded-full border border-white/10 uppercase tracking-widest text-gray-300">
                        Interactive Simulation &bull; {GLASS_PROPERTIES[params.type].name}
                    </div>
                </div>
                
                {/* 3D Legend Overlay */}
                <div className="absolute bottom-10 right-10 text-right space-y-1 pointer-events-none opacity-50">
                    <p className="text-[10px] uppercase text-gray-400">Material Constant E: {GLASS_PROPERTIES[params.type].elasticModulus} GPa</p>
                    <p className="text-[10px] uppercase text-gray-400">Fracture Point: {GLASS_PROPERTIES[params.type].fractureLimit} MPa</p>
                </div>
            </div>
        </div>
    );
};

const root = ReactDOM.createRoot(document.getElementById('root'));
root.render(<App />);
