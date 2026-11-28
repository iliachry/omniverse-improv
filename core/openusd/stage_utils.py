"""OpenUSD Authoring Utilities.
Common helper functions for creating, structuring, and decorating standalone USD stages.
Works with standalone pxr.Usd (from usd-core package or Omniverse Python environment).
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple, Union
from pxr import Gf, Sdf, Usd, UsdGeom, UsdLux, UsdShade, UsdPhysics


def create_stage(file_path: str, up_axis: str = "Y", meters_per_unit: float = 0.01) -> Usd.Stage:
    """Creates a new USD Stage with standard axis and unit metadata.
    
    Args:
        file_path: Target path (.usda, .usdc, or .usd).
        up_axis: 'Y' or 'Z' (default 'Y' for Omniverse).
        meters_per_unit: Scale factor (0.01 for centimeters, 1.0 for meters).
    """
    stage = Usd.Stage.CreateNew(file_path)
    if up_axis.upper() == "Y":
        UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.y)
    else:
        UsdGeom.SetStageUpAxis(stage, UsdGeom.Tokens.z)
    UsdGeom.SetStageMetersPerUnit(stage, meters_per_unit)
    return stage


#: Decimal places kept for every authored floating-point value. Six decimals is
#: sub-micron at the repo's centimetre scale, and it absorbs the last-ULP
#: differences that libm `sin`/`cos` produce across macOS, Linux and Windows.
CANONICAL_DECIMALS = 6

_VEC_TYPES = (
    Gf.Vec2d, Gf.Vec2f, Gf.Vec2h, Gf.Vec3d, Gf.Vec3f, Gf.Vec3h, Gf.Vec4d, Gf.Vec4f, Gf.Vec4h,
)
_QUAT_TYPES = (Gf.Quatd, Gf.Quatf, Gf.Quath)


def canonical_float(value: float, decimals: int = CANONICAL_DECIMALS) -> float:
    """Round to `decimals` places and fold -0.0 into 0.0 so text output is platform-stable."""
    r = round(float(value), decimals)
    return 0.0 if r == 0.0 else r


def _canonical_value(value: Any, decimals: int) -> Any:
    """Return a rounded copy of a float-bearing USD value, or None if the type is not float-based."""
    if isinstance(value, bool):
        return None
    if isinstance(value, float):
        return canonical_float(value, decimals)
    if isinstance(value, _VEC_TYPES):
        return type(value)(*[canonical_float(c, decimals) for c in value])
    if isinstance(value, _QUAT_TYPES):
        im = value.GetImaginary()
        return type(value)(
            canonical_float(value.GetReal(), decimals),
            *[canonical_float(c, decimals) for c in im],
        )
    type_name = type(value).__name__
    if type_name in ("FloatArray", "DoubleArray", "HalfArray"):
        return type(value)([canonical_float(c, decimals) for c in value])
    # Vt arrays of floats or float vectors (e.g. Mesh points, extents).
    if type_name.startswith("Vec") and type_name.endswith("Array") and len(value) > 0:
        first = value[0]
        if isinstance(first, float):
            return type(value)([canonical_float(c, decimals) for c in value])
        if isinstance(first, _VEC_TYPES):
            return type(value)([type(first)(*[canonical_float(c, decimals) for c in v]) for v in value])
    return None


def canonicalize_stage(stage: Usd.Stage, decimals: int = CANONICAL_DECIMALS) -> int:
    """Round authored float values (defaults and time samples) in place: scalars, Gf vectors and
    quaternions, and Vt float/double/half and float-vector arrays. Matrices are left untouched.

    Returns the number of values rewritten. Running it twice changes nothing (idempotent).
    """
    changed = 0
    for prim in stage.TraverseAll():
        for attr in prim.GetAuthoredAttributes():
            if attr.HasAuthoredValue():
                cur = attr.Get()
                new = _canonical_value(cur, decimals) if cur is not None else None
                if new is not None and new != cur:
                    attr.Set(new)
                    changed += 1
            for t in attr.GetTimeSamples():
                cur = attr.Get(t)
                new = _canonical_value(cur, decimals) if cur is not None else None
                if new is not None and new != cur:
                    attr.Set(new, t)
                    changed += 1
    return changed


def ensure_default_prim(stage: Usd.Stage, preferred: str = "/World") -> Optional[Usd.Prim]:
    """Set the stage defaultPrim (required by AR QuickLook and by USD references) if unset."""
    current = stage.GetDefaultPrim()
    if current and current.IsValid():
        return current
    prim = stage.GetPrimAtPath(preferred)
    if not prim or not prim.IsValid():
        roots = [p for p in stage.GetPseudoRoot().GetChildren() if p.IsDefined()]
        prim = roots[0] if roots else None
    if prim is not None:
        stage.SetDefaultPrim(prim)
    return prim


def save_stage(stage: Usd.Stage, decimals: int = CANONICAL_DECIMALS) -> None:
    """Canonical save used by every generator: defaultPrim + rounded floats, then write."""
    ensure_default_prim(stage)
    canonicalize_stage(stage, decimals)
    stage.GetRootLayer().Save()


def setup_physics_scene(
    stage: Usd.Stage,
    scene_path: str = "/World/PhysicsScene",
    gravity_magnitude: float = 981.0,
    gravity_dir: Tuple[float, float, float] = (0.0, -1.0, 0.0)
) -> UsdPhysics.Scene:
    """Creates a UsdPhysics.Scene on the stage."""
    scene = UsdPhysics.Scene.Define(stage, scene_path)
    scene.CreateGravityMagnitudeAttr().Set(gravity_magnitude)
    scene.CreateGravityDirectionAttr().Set(Gf.Vec3f(*gravity_dir))
    return scene


def create_pbr_material(
    stage: Usd.Stage,
    mat_path: str,
    diffuse_color: Tuple[float, float, float] = (0.8, 0.8, 0.8),
    roughness: float = 0.3,
    metallic: float = 0.0,
    emissive_color: Tuple[float, float, float] = (0.0, 0.0, 0.0),
    opacity: float = 1.0,
    ior: float = 1.5
) -> UsdShade.Material:
    """Creates a UsdPreviewSurface material network."""
    material = UsdShade.Material.Define(stage, mat_path)
    shader = UsdShade.Shader.Define(stage, f"{mat_path}/PBRShader")
    shader.CreateIdAttr("UsdPreviewSurface")

    shader.CreateInput("diffuseColor", Sdf.ValueTypeNames.Color3f).Set(Gf.Vec3f(*diffuse_color))
    shader.CreateInput("roughness", Sdf.ValueTypeNames.Float).Set(roughness)
    shader.CreateInput("metallic", Sdf.ValueTypeNames.Float).Set(metallic)
    shader.CreateInput("emissiveColor", Sdf.ValueTypeNames.Color3f).Set(Gf.Vec3f(*emissive_color))
    shader.CreateInput("opacity", Sdf.ValueTypeNames.Float).Set(opacity)
    shader.CreateInput("ior", Sdf.ValueTypeNames.Float).Set(ior)

    material.CreateSurfaceOutput().ConnectToSource(shader.ConnectableAPI(), "surface")
    return material


def bind_material(prim: Usd.Prim, mat_target: Union[str, Sdf.Path, UsdShade.Material]) -> None:
    """Binds a UsdShade.Material to a USD Prim."""
    if isinstance(mat_target, UsdShade.Material):
        material = mat_target
    else:
        stage = prim.GetStage()
        path = Sdf.Path(mat_target) if isinstance(mat_target, str) else mat_target
        mat_prim = stage.GetPrimAtPath(path)
        if not mat_prim.IsValid():
            return
        material = UsdShade.Material(mat_prim)
    UsdShade.MaterialBindingAPI.Apply(prim).Bind(material)


def add_dome_light(
    stage: Usd.Stage,
    light_path: str = "/World/Lights/DomeLight",
    intensity: float = 1000.0,
    color: Tuple[float, float, float] = (1.0, 1.0, 1.0)
) -> UsdLux.DomeLight:
    """Adds an ambient HDRI / DomeLight to the stage."""
    dome = UsdLux.DomeLight.Define(stage, light_path)
    dome.CreateIntensityAttr().Set(intensity)
    dome.CreateColorAttr().Set(Gf.Vec3f(*color))
    return dome


def add_distant_light(
    stage: Usd.Stage,
    light_path: str = "/World/Lights/DistantLight",
    intensity: float = 3000.0,
    color: Tuple[float, float, float] = (1.0, 0.96, 0.9),
    rotation_xyz: Tuple[float, float, float] = (-45.0, 45.0, 0.0)
) -> UsdLux.DistantLight:
    """Adds a directional Sun / DistantLight to the stage."""
    light = UsdLux.DistantLight.Define(stage, light_path)
    light.CreateIntensityAttr().Set(intensity)
    light.CreateColorAttr().Set(Gf.Vec3f(*color))
    xformable = UsdGeom.Xformable(light)
    xformable.AddRotateXYZOp().Set(Gf.Vec3f(*rotation_xyz))
    return light


def add_ground_plane(
    stage: Usd.Stage,
    plane_path: str = "/World/Environment/GroundPlane",
    size: float = 2000.0,
    material_path: Optional[Union[str, Sdf.Path, UsdShade.Material]] = None
) -> UsdGeom.Plane:
    """Adds a static ground plane with collision."""
    plane = UsdGeom.Plane.Define(stage, plane_path)
    plane.CreateAxisAttr().Set("Y")
    plane.CreateLengthAttr().Set(size)
    plane.CreateWidthAttr().Set(size)

    # Static collider
    collision = UsdPhysics.CollisionAPI.Apply(plane.GetPrim())
    collision.CreateCollisionEnabledAttr().Set(True)

    if material_path is not None:
        bind_material(plane.GetPrim(), material_path)

    return plane

