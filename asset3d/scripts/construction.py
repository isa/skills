"""Compose fitted native geometry from measured landmarks in one coordinate frame."""
import math


def member(start, end, diameter, material, **finish):
    """A cylindrical strut with its cap centers exactly at the supplied points."""
    dx,dy,dz=(b-a for a,b in zip(start,end))
    length=math.hypot(dx,dy,dz)
    if length<=0 or diameter<=0:
        raise ValueError("A member needs separated endpoints and a positive diameter")
    tilt=math.degrees(math.atan2(dz,dy))
    lean=-math.degrees(math.asin(max(-1,min(1,dx/length))))
    return {"shape":"cylinder","size":[diameter,length,diameter],
            "at":[(a+b)*.5 for a,b in zip(start,end)],"rot":[tilt,0,lean],"mat":material,**finish}


def local(point, origin):
    """Express a reference landmark relative to a translated, unrotated parent."""
    return [a-b for a,b in zip(point,origin)]
