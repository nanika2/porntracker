import { useEffect, useMemo, useRef, type ComponentRef } from "react";
import { Canvas } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import * as THREE from "three";
import type { BodyModelAggregate } from "./analyticsUtils";
import { computeMannequinParams, type MannequinGeometryParams } from "./bodyModelParams";

type BodyModel3DProps = {
  aggregate: BodyModelAggregate;
};

const DEFAULT_CAMERA_POS: [number, number, number] = [0, 0.95, 2.65];
const DEFAULT_TARGET: [number, number, number] = [0, 0.85, 0];

/**
 * Low-poly (~1,500 tris), non-photorealistic parametric mannequin built from a
 * standardized LatheGeometry torso and simple primitive limbs.
 * Unmeasured dimensions use neutral architectural proportions and are clearly
 * flagged as placeholders in the coverage table beside the canvas.
 */
function ParametricMannequin({ params }: { params: MannequinGeometryParams }) {
  const h = params.totalHeightM;
  const torsoHeight = h * 0.34;
  const pelvisY = h * 0.48;
  const legLength = h * 0.47;
  const neckBaseY = pelvisY + torsoHeight;
  const headCenterY = h * 0.935;
  const armLength = h * 0.33;

  // Build standardized low-poly lathe profile (18 radial segments) and dispose on update/unmount.
  const torsoGeometry = useMemo(() => {
    const pts: THREE.Vector2[] = [
      new THREE.Vector2(0.02, 0),
      new THREE.Vector2(params.hipRadiusM * 0.92, torsoHeight * 0.08),
      new THREE.Vector2(params.hipRadiusM, torsoHeight * 0.22),
      new THREE.Vector2(params.waistRadiusM, torsoHeight * 0.50),
      new THREE.Vector2(params.bustRadiusM, torsoHeight * 0.76),
      new THREE.Vector2(params.shoulderRadiusM * 0.88, torsoHeight * 0.93),
      new THREE.Vector2(0.052, torsoHeight),
    ];
    return new THREE.LatheGeometry(pts, 18);
  }, [params.hipRadiusM, params.waistRadiusM, params.bustRadiusM, params.shoulderRadiusM, torsoHeight]);

  useEffect(() => {
    return () => {
      torsoGeometry.dispose();
    };
  }, [torsoGeometry]);

  const bodyMeasured = params.dimensions.some(
    d => (d.key === "bustCm" || d.key === "waistCm" || d.key === "hipsCm") && d.measured
  );
  const torsoColor = bodyMeasured ? "#a7b4c9" : "#646d7d";
  const limbColor = "#7f899c";
  const legRadiusTop = 0.068 * params.limbScale;
  const legRadiusBottom = 0.042 * params.limbScale;
  const armRadius = 0.036 * params.limbScale;
  const hipOffsetX = Math.max(params.hipRadiusM * 0.52, 0.075);
  const shoulderOffsetX = Math.max(params.shoulderRadiusM * 0.95, 0.145);

  return (
    <group position={[0, 0, 0]}>
      {/* Neutral floor reference disc */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0, 0]}>
        <circleGeometry args={[0.55, 24]} />
        <meshStandardMaterial color="#252a34" roughness={0.95} metalness={0} />
      </mesh>

      {/* Head */}
      <mesh position={[0, headCenterY, 0]}>
        <sphereGeometry args={[h * 0.062, 16, 12]} />
        <meshStandardMaterial color="#8f99ab" roughness={0.7} metalness={0.05} />
      </mesh>

      {/* Neck */}
      <mesh position={[0, neckBaseY + h * 0.03, 0]}>
        <cylinderGeometry args={[0.042, 0.048, h * 0.06, 12]} />
        <meshStandardMaterial color={limbColor} roughness={0.7} />
      </mesh>

      {/* Parametric torso (wider laterally via mild X/Z aspect scaling) */}
      <mesh geometry={torsoGeometry} position={[0, pelvisY, 0]} scale={[1.1, 1, 0.86]}>
        <meshStandardMaterial color={torsoColor} roughness={0.55} metalness={0.08} />
      </mesh>

      {/* Arms (low-poly cylinders) */}
      <mesh position={[-shoulderOffsetX, neckBaseY - armLength * 0.52, 0]} rotation={[0, 0, 0.08]}>
        <cylinderGeometry args={[armRadius, armRadius * 0.82, armLength, 10]} />
        <meshStandardMaterial color={limbColor} roughness={0.75} />
      </mesh>
      <mesh position={[shoulderOffsetX, neckBaseY - armLength * 0.52, 0]} rotation={[0, 0, -0.08]}>
        <cylinderGeometry args={[armRadius, armRadius * 0.82, armLength, 10]} />
        <meshStandardMaterial color={limbColor} roughness={0.75} />
      </mesh>

      {/* Legs (low-poly cylinders) */}
      <mesh position={[-hipOffsetX, legLength * 0.5, 0]}>
        <cylinderGeometry args={[legRadiusTop, legRadiusBottom, legLength, 12]} />
        <meshStandardMaterial color={limbColor} roughness={0.75} />
      </mesh>
      <mesh position={[hipOffsetX, legLength * 0.5, 0]}>
        <cylinderGeometry args={[legRadiusTop, legRadiusBottom, legLength, 12]} />
        <meshStandardMaterial color={limbColor} roughness={0.75} />
      </mesh>
    </group>
  );
}

export default function BodyModel3D({ aggregate }: BodyModel3DProps) {
  const params = useMemo(() => computeMannequinParams(aggregate), [aggregate]);
  const controlsRef = useRef<ComponentRef<typeof OrbitControls> | null>(null);

  function resetCamera() {
    const controls = controlsRef.current;
    if (!controls) return;
    controls.object.position.set(...DEFAULT_CAMERA_POS);
    controls.target.set(...DEFAULT_TARGET);
    controls.update();
  }

  return (
    <article className="surface chart-panel">
      <div className="section-head">
        <div>
          <h3>Aggregate 3D parametric mannequin</h3>
          <p className="helper">
            Appearance-weighted average over {params.contributingAppearances} session appearance(s)
            from {params.uniquePerformers} unique performer(s). Neutral, low-poly, on-demand rendering.
          </p>
        </div>
        {params.hasAnyMeasurement && (
          <button type="button" className="secondary" onClick={resetCamera}>
            Reset camera
          </button>
        )}
      </div>

      {!params.hasAnyMeasurement ? (
        <p className="helper">
          No published numeric body measurements are available in your logged viewing sessions yet.
          Afterlog does not fabricate placeholder averages as real measurements — log sessions linked to
          performers with published height, weight, or body dimensions to activate the 3D model.
        </p>
      ) : (
        <div className="content-grid">
          <div style={{ width: "100%", height: 340, borderRadius: 10, overflow: "hidden", background: "#141820" }}>
            <Canvas
              frameloop="demand"
              dpr={[1, 1.5]}
              shadows={false}
              camera={{ position: DEFAULT_CAMERA_POS, fov: 36, near: 0.1, far: 25 }}
              gl={{ antialias: true, powerPreference: "low-power" }}
            >
              <ambientLight intensity={0.75} />
              <directionalLight position={[2.2, 3.5, 3]} intensity={1.1} />
              <directionalLight position={[-2, 1.8, -2]} intensity={0.45} />
              <ParametricMannequin params={params} />
              <OrbitControls
                ref={controlsRef}
                target={DEFAULT_TARGET}
                enableDamping={false}
                minDistance={1.1}
                maxDistance={5.5}
                maxPolarAngle={Math.PI * 0.52}
              />
            </Canvas>
          </div>

          <div className="table-surface">
            <table>
              <thead>
                <tr>
                  <th>Parameter</th>
                  <th>Mean</th>
                  <th>Available</th>
                  <th>Missing</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {params.dimensions.map(dim => (
                  <tr key={dim.key}>
                    <td>{dim.label}</td>
                    <td>{dim.measured && dim.mean !== null ? `${dim.mean} ${dim.unit}` : "—"}</td>
                    <td>{dim.availableCount} / {dim.totalObservations}</td>
                    <td>{dim.missingPercent}%</td>
                    <td>{dim.measured ? "Measured" : "Neutral placeholder"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="helper">
              Rotates, zooms, and pans on demand (zero idle GPU usage). Unmeasured bands use neutral
              architectural proportions and are labeled above. Categorical traits (Small/Medium/Large,
              cup labels) stay separate in the dashboard and are never converted to numeric dimensions.
            </p>
          </div>
        </div>
      )}
    </article>
  );
}
