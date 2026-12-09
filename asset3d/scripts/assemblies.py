"""Geometry and shared-drive mechanisms for the illustrative reference assemblies."""
import math
import json
from pathlib import Path

def solid(shape, mat, size, at=(0,0,0), rot=(0,0,0), **extra):
    return dict(shape=shape, mat=mat, size=list(size), at=list(at), rot=list(rot), **extra)

def box(mat, size, at=(0,0,0), **kw):
    return solid("box", mat, size, at, **kw)

def cyl(mat, diameter, height, at=(0,0,0), **kw):
    return solid("cylinder", mat, (diameter,height,diameter), at, **kw)

def oval(mat, size, at=(0,0,0), **kw):
    return solid("ellipsoid", mat, size, at, **kw)

def washer(mat, diameter, height, bore, at=(0,0,0), **kw):
    return solid("ring", mat, (diameter,height,diameter), at, bore=bore, **kw)

def tube(mat, radius, path, **kw):
    return dict(shape="tube", mat=mat, radius=radius, path=[list(p) for p in path], **kw)

def lathe(mat, profile, at=(0,0,0), **kw):
    return dict(shape="lathe", mat=mat, profile=[list(p) for p in profile], at=list(at), **kw)

def plate(mat, profile, depth, at=(0,0,0), **kw):
    return dict(shape="outline", mat=mat, profile=[list(p) for p in profile], depth=depth, at=list(at), **kw)

def part(key, name, why, at, explode, pieces, shell=False, **extra):
    return dict(id=key, name=name, why=why, at=list(at), explode=list(explode), pieces=pieces, shell=shell, **extra)

def espresso():
    p = []
    p.append(part("base","Machine base","The weighted base holds the pump and keeps the cup steady while water is forced through the coffee.",(0,0,0),(0,-0.85,0),[
        box("enamel",(2.4,.23,2.38),(0,.13,.05)), box("graphite",(2.28,.08,2.24),(0,.035,.05)),
        *[cyl("rubber",.29,.11,(x,-.025,z)) for x in (-.9,.9) for z in (-.78,.9)]]))
    p.append(part("case","Enamel housing","The curved metal casing protects the pump, water lines and heater. Its open front leaves room for a cup.",(0,0,0),(-1.65,.25,-.6),[
        box("enamel",(2.16,2.56,.18),(0,1.51,-.91)),
        *[box("enamel",(.14,2.54,.94),(x,1.51,-.49)) for x in (-1.005,1.005)],
        box("enamel",(2.08,2.36,.115),(0,1.47,-.06)),
        box("steel",(1.85,1.84,.044),(0,1.30,.020)),
        *[cyl("silver",.067,.024,(x,y,.051),rot=(90,0,0)) for x in (-.84,.84) for y in (.49,2.09)],
        *[box("graphite",(.044,.008,.010),(x,y,.065),rot=(0,0,26)) for x in (-.84,.84) for y in (.49,2.09)],
        *[box("ink",(.035,.058,.34),(1.079,1.81+i*.133,-.44)) for i in range(5)]],True))
    p.append(part("bonnet","Brew-head canopy","The overhanging canopy supports the brew head and carries the pressure dial and brew switch.",(0,2.58,0),(0,1.48,-.14),[
        box("enamel",(2.33,.69,1.96),(0,.13,-.04)), box("brass",(2.29,.045,1.90),(0,-.185,-.04)),
        box("enamel",(2.20,.08,1.84),(0,.49,-.03)),
        *[tube("silver",.027,[(x,.59,-.61),(x,.67,-.62),(x,.67,.43),(x,.58,.45)]) for x in (-.91,.91)],
        *[box("graphite",(.62,.025,.037),(0,.543,-.47+i*.12)) for i in range(5)]],True))
    p.append(part("gauge","Pressure gauge","Water pressure deflects the pointer. The scale lets the operator see pressure rise as the puck resists flow.",(-.46,2.74,.942),(-1.45,.85,1),[
        cyl("brass",.56,.095,(0,0,.02),rot=(90,0,0)),cyl("cream",.475,.025,(0,0,.078),rot=(90,0,0)),
        solid("dial","cream",(.452,.452,.01),(0,0,.095),instrument="brew-pressure"),
        cyl("graphite",.068,.018,(0,0,.126),rot=(90,0,0))]))
    p.append(part("needle","Gauge pointer","The pointer moves across the dial as the pump builds pressure and swings back when the brew cycle releases it.",(-.46,2.74,1.059),(-1.06,1.14,1.43),[
        plate("red",[(-.009,-.034),(.010,-.034),(.004,.145),(-.004,.145)],.014)],
        motion=dict(kind="dialNeedle",instrument="brew-pressure"),instrument="brew-pressure"))
    p.append(part("switch","Brew switch","Closing this switch energizes the pump. The amber lamp shows the active brew circuit.",(.46,2.73,.96),(1.02,.95,1.28),[
        cyl("graphite",.245,.08,(0,0,.008),rot=(90,0,0)),cyl("brass",.21,.06,(0,0,.065),rot=(90,0,0)),
        oval("amber",(.113,.113,.065),(0,.001,.11)),box("cream",(.15,.026,.018),(0,-.182,0))]))
    p.append(part("tray","Drip tray","The slotted grate supports the cup and lets spills drain into the shallow tray underneath.",(0,.303,.71),(.04,-.35,1.65),[
        box("graphite",(1.98,.095,.90)),box("silver",(1.91,.036,.85),(0,.062,0)),
        *[box("graphite",(1.55,.018,.035),(0,.086,-.31+i*.103)) for i in range(7)]]))
    p.append(part("reservoir","Water tank","This removable tank stores cold water and feeds the pump inlet near its base.",(-.61,1.52,-.55),(-1.85,.35,-1.24),[
        box("glass",(.60,1.85,.55)),box("water",(.53,1.15,.49),(0,-.30,0)),box("graphite",(.63,.095,.58),(0,.93,0))],True))
    p.append(part("pump","Vibration pump","An electromagnetic coil pulls the spring-loaded plunger back and forth to move water into the boiler.",(.11,.81,-.47),(1.57,-.36,-.62),[
        washer("copper",.47,.75,.60),washer("graphite",.53,.08,.37,(0,-.33,0)),washer("graphite",.53,.08,.37,(0,.33,0)),
        *[washer("brass",.48,.026,.69,(0,-.22+i*.075,0)) for i in range(7)]],True))
    p.append(part("plunger","Pump plunger","The return stroke admits water. The forward stroke displaces it through the outlet check valve.",(.11,.81,-.47),(1.86,-1.12,.22),[
        cyl("silver",.17,.49),cyl("rubber",.25,.10,(0,.21,0)),cyl("brass",.115,.23,(0,-.31,0))],
        motion=dict(kind="slide",axis="y",amplitude=.115,rate=7)))
    p.append(part("boiler","Boiler","The boiler holds a small volume of hot water so the pump can feed the brew head at a stable temperature.",(.42,1.80,-.46),(1.93,.48,-1.26),[
        lathe("copper",[(0,-.49),(.28,-.49),(.355,-.39),(.355,.35),(.30,.46),(.075,.46),(.075,.415),(.275,.415),(.31,.33),(.31,-.33),(.25,-.435),(.072,-.435),(.072,-.49)]),
        washer("brass",.76,.07,.77,(0,.29,0)),cyl("brass",.19,.14,(0,.51,0)),cyl("brass",.16,.15,(0,-.54,0))],True))
    coil = [(.20*math.cos(i*math.pi/9),-.31+i*.011,.20*math.sin(i*math.pi/9)) for i in range(55)]
    p.append(part("element","Heating element","An insulated resistive element transfers heat into the water held inside the boiler.",(.42,1.80,-.46),(2.38,1.33,-.3),[
        tube("amber",.032,coil),cyl("graphite",.23,.07,(0,-.35,0))]))
    line=[(.42,2.32,-.46),(.42,2.6,-.42),(.22,2.64,.28),(0,2.5,.60),(0,2.24,.61)]
    inlet=[(-.61,.63,-.55),(-.61,.41,-.46),(-.23,.39,-.47),(.11,.43,-.47)]
    outlet=[(.11,1.23,-.47),(.11,1.37,-.42),(.38,1.39,-.42),(.42,1.23,-.46)]
    p.append(part("circuit","Water circuit","The inlet connects tank and pump. The second line feeds the boiler, and the upper line carries hot water to the brew head.",(0,0,0),(-.85,.36,1.44),[
        tube("teal",.060,inlet),tube("brass",.047,outlet),tube("copper",.059,line)]))
    p.append(part("group","Group head","The brew head spreads hot water across the coffee bed, helping the puck extract evenly.",(0,2.20,.62),(-1.06,.20,1.85),[
        lathe("silver",[(0,-.19),(.30,-.19),(.37,-.13),(.39,-.035),(.31,.02),(.31,.13),(0,.13)]),
        washer("graphite",.68,.05,.74,(0,-.18,0))]))
    p.append(part("filter","Portafilter","The handled basket locks against the group head. Its perforated floor holds the grounds while espresso passes through.",(0,1.93,.62),(.72,-.02,2.04),[
        lathe("silver",[(0,-.17),(.24,-.17),(.325,-.08),(.34,.075),(.36,.09),(.36,.14),(.28,.14),(.27,-.04),(0,-.09)]),
        cyl("coffee",.55,.065,(0,.065,0)),cyl("brass",.13,.13,(0,-.215,0)),
        tube("brass",.098,[(.27,0,0),(.49,-.025,.035),(.59,-.045,.07)]),
        lathe("wood",[(.071,0),(.106,.04),(.10,.16),(.125,.62),(.13,.71),(.10,.76),(.04,.78)],(.52,-.034,.055),rot=[10,0,-95]),
        washer("brass",.213,.078,.70,(.595,-.041,.062),rot=(10,0,-95))]))
    p.append(part("wand","Steam wand","Opening the steam valve sends steam through this swiveling tube to heat and aerate milk.",(.80,2.27,.53),(1.64,-.16,1.08),[
        oval("brass",(.24,.23,.24)),tube("silver",.058,[(0,-.02,0),(.13,-.22,.04),(.18,-.45,.13),(.19,-.74,.24),(.28,-1.00,.34)]),
        tube("rubber",.086,[(.17,-.42,.12),(.18,-.56,.17),(.19,-.70,.22)]),
        tube("graphite",.07,[(.266,-.95,.32),(.30,-1.055,.36)])]))
    cup_profile=[(0,0),(.21,0),(.26,.035),(.27,.10),(.372,.48),(.374,.53),(.357,.55),(.333,.525),(.31,.45),(.224,.12),(0,.08)]
    p.append(part("cup","Demitasse cup","The flared ceramic cup catches the espresso. Its open rim makes the stream and crema visible.",(0,.399,.65),(-1.34,-.61,1.32),[
        lathe("cream",cup_profile),tube("cream",.055,[(-.31,.44,0),(-.51,.46,0),(-.59,.34,0),(-.53,.21,0),(-.28,.16,0)]),
        washer("copper",.542,.027,.92,(0,.11,0))]))
    drip=[(0,1.65,.62),(.002,1.37,.622),(.001,1.09,.63),(0,.835,.64)]
    p.append(part("espresso","Espresso stream","Once pressure builds, a narrow stream leaves the basket and collects in the cup. Its level rises until the pump stops.",(0,0,0),(-.43,-.45,2.12),[
        cyl("coffee",.023,1,(0,1.65,.62),top=1.30,motion=dict(kind="brewStream")),
        oval("coffee",(.034,.061,.034),motion={"kind":"flow","path":[list(pt) for pt in drip],"window":[.875,.94],
             "transport":{"state":"liquid","substance":"brewed espresso","from":{"part":"filter","at":[0,-.28,0]},"to":{"part":"cup","at":[0,.436,-.01]}}}),
        cyl("coffee",.48,.022,(0,.548,.65),motion=dict(kind="brewFill")),washer("coffee",.465,.009,.82,(0,.562,.65),color="#ae7952",motion=dict(kind="brewFill"))]))
    next(item for item in p if item["id"]=="gauge")["instrument"]="brew-pressure"
    capillary=[(.23,2.64,.27),(-.20,2.67,.37),(-.46,2.73,.69),(-.46,2.74,.93)]
    steam=[(.42,2.31,-.46),(.67,2.46,-.44),(.80,2.46,.26),(.80,2.27,.53)]
    p.append(part("steam-valve","Steam valve","A handwheel opens the boiler steam outlet to the wand. The valve stays shut during espresso extraction.",(0,0,0),(2.17,.64,.40),[
        tube("copper",.049,steam),cyl("brass",.14,.31,(.86,2.47,.32),rot=(0,0,-90)),
        cyl("wood",.233,.25,(1.15,2.47,.32),rot=(0,0,-90))]))
    next(a for a in p if a["id"]=="gauge")["pieces"].append(tube("copper",.024,[(x+.46,y-2.74,z-.942) for x,y,z in capillary]))
    return dict(period=6.4, instruments={"brew-pressure":dict(unit="bar", min=0,max=12,marks=[0,3,6,9,12],samples=[[0,0],[.13,0],[.40,9],[.78,9],[.96,0],[1,0]])}, checks=[
        dict(kind="slider",a="pump",b="plunger",axis="y",stroke=.23),
        dict(kind="path",part="circuit",piece=0,a="reservoir",pa=[0,-.89,0],b="pump",pb=[0,-.38,0]),
        dict(kind="path",part="circuit",piece=1,a="pump",pa=[0,.42,0],b="boiler",pb=[0,-.57,0]),
        dict(kind="path",part="circuit",piece=2,a="boiler",pa=[0,.52,0],b="group",pb=[0,.04,-.01]),
        dict(kind="path",part="steam-valve",piece=0,a="boiler",pa=[0,.51,0],b="wand",pb=[0,0,0])], stages=["Drawing water","Building pressure","Extracting espresso","Releasing pressure"], parts=p)

def planetary():
    sun, planet, module = 24, 18, .070
    ring = sun + 2*planet
    orbit = module * (sun + planet) / 2
    carrier_rate = sun / (sun + ring)
    planet_rate = -(1-carrier_rate)*sun/planet
    spin = lambda rate: dict(kind="spin",axis="z",rate=rate)
    front = (90,0,0)
    def toothed(material, teeth, thick, internal=False):
        d = module*teeth
        return solid("internalGear" if internal else "gear",material,(d,thick,d),rot=front,teeth=teeth,bore=.23)
    p = [
        part("ring","Fixed ring gear","The housing holds these 60 inward-facing teeth still. Each planet rolls around the inner pitch circle.",(0,0,0),(0,0,-1.0),[
            toothed("enamel",ring,.43,True),
            *[cyl("brass",.105,.04,(2.28*math.cos(i*math.pi/4),2.28*math.sin(i*math.pi/4),.226),rot=front) for i in range(8)]],True),
        part("sun","Sun gear","The 24-tooth input gear drives all three planets. Its teeth share their pitch and pressure angle.",(0,0,0),(0,0,1.62),[
            toothed("brass",sun,.38),washer("copper",.62,.05,.60,(0,0,.208),rot=front)],motion=spin(1)),
        part("input","Input shaft","The keyed shaft transmits the input rotation directly to the central sun gear.",(0,0,0),(.05,.12,2.41),[
            cyl("steel",.36,.82,(0,0,.36),rot=front),box("brass",(.108,.073,.37),(0,.161,.56))],parent="sun"),
        part("carrier","Planet carrier","The three pins share one rigid carrier. With the ring fixed, the carrier turns twice for every seven turns of the sun.",(0,0,0),(0,0,-2.05),[
            cyl("graphite",.78,.18,(0,0,-.37),rot=front)],motion=spin(carrier_rate)),
        part("output","Output shaft","The rear hub rotates with the carrier and delivers the reduced speed to the load.",(0,0,0),(.04,-.04,-2.94),[
            cyl("silver",.50,.84,(0,0,-.81),rot=front),box("ink",(.092,.069,.42),(0,.223,-.98))],parent="carrier")
    ]
    for i in range(3):
        ang=2*math.pi*i/3
        x,y=orbit*math.cos(ang),orbit*math.sin(ang)
        arm_end = (x,y,-.37)
        p[3]["pieces"].extend([tube("graphite",.18,[(0,0,-.37),arm_end]),
                               cyl("steel",.276,.65,(x,y,-.085),rot=front),cyl("silver",.33,.055,(x,y,.258),rot=front)])
        p.append(part("planet-"+str(i+1),"Planet gear "+str(i+1),"Its 18 teeth mesh with both the sun and ring. The gear turns on its carrier pin while the pin orbits the sun.",(x,y,0),
                      (math.cos(ang)*1.45,math.sin(ang)*1.45,.83+i*.12),[
            toothed("copper" if i==0 else "light",planet,.36),
            cyl("graphite",.062,.019,(.34,.09,.192),rot=front)],
            rot=[0,0,180/planet],parent="carrier",motion=spin(planet_rate)))
    return dict(period=5,stages=["Sun drives planets and carrier"],parts=p,
                checks=[dict(kind="gearMesh", a="sun",b="planet-"+str(i)) for i in (1,2,3)]+
                       [dict(kind="gearMesh",a="ring",b="planet-"+str(i)) for i in (1,2,3)])

def engine():
    r, length = .49, 1.28
    front=(90,0,0)
    move=lambda kind:dict(kind=kind,r=r,length=length,rate=2)
    p=[
        part("crankcase","Crankcase","The case supports the main bearings and surrounds the rotating crankshaft and connecting rod.",(0,0,0),(-1.43,-.38,-.48),[
            washer("enamel",1.78,.94,.85,rot=front),box("enamel",(1.82,.16,1.13),(0,-.86,0)),
            *[cyl("brass",.085,.046,(.82*math.cos(i*math.pi/4),.82*math.sin(i*math.pi/4),.49),rot=front) for i in range(8)]],True),
        part("crank","Crankshaft","Two offset crank webs carry the crankpin. Rotation of that pin sets the piston stroke to twice the crank radius.",(0,0,0),(.11,-.78,1.18),[
            *[oval("steel",(.49,1.07,.18),(0,.04,z)) for z in (-.25,.25)],
            cyl("silver",.213,.38,(0,r,0),rot=front),
            *[cyl("steel",.29,.48,(0,0,z),rot=front) for z in (-.48,.48)]],motion=dict(kind="spin",axis="z",rate=2)),
        part("rod","Connecting rod","The big end rotates on the crankpin. The small end pivots on the wrist pin, preserving the distance between the two pins.",(0,0,0),(-.95,.08,1.91),[
            washer("brass",.365,.205,.60,rot=front),
            plate("brass",[(-.124,.07),(-.071,length-.13),(-.104,length-.036),(.104,length-.036),(.071,length-.13),(.124,.07)],.132),
            washer("brass",.250,.157,.56,(0,length,0),rot=front)],motion=move("rod")),
        part("piston","Piston and wrist pin","The wrist pin joins the rod to the piston. The skirt guides its straight travel, and the rings seal the cylinder against gas leakage.",(0,0,0),(0,1.06,1.05),[
            lathe("silver",[(.29,-.21),(.329,-.19),(.335,.16),(.326,.208),(0,.208)]),
            *[washer("graphite",.677,.022,.94,(0,.146-i*.047,0)) for i in range(3)],
            cyl("steel",.138,.60,(0,0,0),rot=front)],motion=move("piston")),
        part("cylinder","Cylinder barrel","The machined bore guides the piston. The fins increase the surface area available to shed heat.",(0,1.34,0),(1.47,.38,-.37),[
            washer("steel",.845,1.47,.81),
            *[washer("graphite",1.02,.047,.678,(0,-.62+i*.144,0)) for i in range(9)]],True),
        part("head","Cylinder head","The head closes the top of the cylinder and supports a spark plug and separate inlet and exhaust passages.",(0,2.18,0),(.0,1.80,-.23),[
            cyl("enamel",1.08,.19),tube("enamel",.123,[(-.23,.01,0),(-.47,.11,0),(-.71,.14,0)]),
            tube("copper",.118,[(.23,.01,0),(.46,.11,0),(.71,.14,0)])],True),
        part("inlet","Intake valve","The inlet valve opens as the piston descends on the intake stroke and closes for compression.",(-.17,2.078,0),(-.95,1.54,.53),[
            cyl("steel",.244,.04),cyl("silver",.055,.41,(0,.212,0)),washer("brass",.13,.04,.41,(0,.4,0))],
             motion=dict(kind="valve",amplitude=-.09,window=[0,.25])),
        part("exhaust","Exhaust valve","The exhaust valve opens on the final upward stroke so the piston can push spent gas out.",(.17,2.078,0),(1.04,1.55,.54),[
            cyl("copper",.234,.04),cyl("silver",.055,.41,(0,.212,0)),washer("brass",.13,.04,.41,(0,.4,0))],
             motion=dict(kind="valve",amplitude=-.09,window=[.75,1])),
        part("plug","Spark plug","A spark at the end of compression ignites the mixture. Expanding gas pushes the piston down on the power stroke.",(0,2.32,-.17),(-.3,2.33,-.65),[
            cyl("steel",.15,.27,(0,-.09,0)),cyl("cream",.124,.24,(0,.14,0)),cyl("graphite",.07,.10,(0,.29,0)),
            *[washer("cream",.167,.026,.71,(0,.056+i*.044,0)) for i in range(4)]]),
        part("flywheel","Flywheel","The flywheel stores rotational energy during the power stroke and helps carry the crank through the other three strokes.",(0,0,0),(.40,-.20,-1.86),[
            washer("graphite",1.64,.17,.74,(0,0,-.60),rot=front),cyl("steel",.44,.23,(0,0,-.60),rot=front),
            *[box("steel",(.14,1.4,.10),(0,0,-.60),rot=(0,0,i*60)) for i in range(3)]],parent="crank")]
    return dict(period=5.6, stages=["Intake stroke","Compression stroke","Power stroke","Exhaust stroke"],parts=p,checks=[
        dict(kind="joint",a="crank",pa=[0,r,0],b="rod",pb=[0,0,0]),
        dict(kind="joint",a="rod",pa=[0,length,0],b="piston",pb=[0,0,0]),
        dict(kind="slider",a="cylinder",b="piston",axis="y",stroke=2*r),
        dict(kind="valveTiming",part="inlet",window=[0,.25]),dict(kind="valveTiming",part="exhaust",window=[.75,1])])

def heart():
    sections=[[-1.65,.42,-.02,.025,.024],[-1.49,.37,0,.28,.21],[-1.10,.24,0,.58,.42],[-.54,.11,0,.86,.59],
              [.0,.02,0,1.0,.68],[.52,-.01,0,1.06,.69],[.91,-.04,-.05,.90,.57],[1.09,-.08,-.10,.53,.36],[1.13,-.10,-.11,.17,.12]]
    p=[part("muscle","Myocardium","The ventricular muscle wall contracts during systole, squeezing the chambers and ejecting blood into the arteries.",(0,0,0),(-1.55,-.1,.80),[
        dict(shape="loft",mat="red",sections=sections),
        tube("coral",.050,[(.25,.76,.61),(.22,.42,.66),(.29,.10,.62),(.39,-.40,.50),(.48,-.89,.36),(.47,-1.28,.19)]),
        tube("coral",.035,[(.27,.14,.63),(.07,-.035,.65),(-.19,-.20,.58),(-.38,-.37,.47)]),
        tube("red",.045,[(-.81,.57,.37),(-.54,.63,.55),(-.12,.69,.62),(.24,.70,.60),(.61,.61,.48)])],True,motion=dict(kind="heartBeat",phase=0))]
    for key,name,position,size,material,is_atrium,lane in [
        ("ra","Right atrium",(-.52,.57,.03),(.77,.68,.74),"blue",True,(-1.25,1.05,.24)),
        ("la","Left atrium",(.48,.63,-.19),(.70,.62,.68),"coral",True,(1.19,1.02,-.42)),
        ("rv","Right ventricle",(-.31,-.14,.12),(.82,1.26,.56),"teal",False,(-1.0,-.98,.15)),
        ("lv","Left ventricle",(.37,-.41,-.10),(.79,1.67,.74),"red",False,(1.27,-.90,-.16))]:
        purposes={"ra":"Receives systemic venous blood from the venae cavae and passes it through the tricuspid valve.",
                  "la":"Receives oxygenated blood from the pulmonary veins and passes it through the mitral valve.",
                  "rv":"Ejects venous blood through the pulmonary valve toward the lungs when the ventricles contract.",
                  "lv":"Ejects oxygenated blood through the aortic valve to the body. Its surrounding muscle wall is the thickest."}
        p.append(part(key,name,purposes[key],position,lane,[oval(material,size,rot=(0,0,-14 if key=="lv" else -9))],
                      motion=dict(kind="heartBeat",phase=.24 if is_atrium else 0)))
    vessels=[
        ("aorta","Aorta","The ascending aorta receives blood from the left ventricle. The arch turns toward the descending aorta.",
         "red",.203,[(.18,.38,-.13),(.17,1.10,-.07),(.20,1.70,-.13),(.50,1.91,-.25),(.76,1.60,-.40),(.72,.76,-.54)],(.86,1.52,-.67)),
        ("pulmonary","Pulmonary trunk","The pulmonary trunk takes blood from the right ventricle and branches toward the two lungs.",
         "blue",.175,[(-.20,.34,.26),(-.11,.84,.42),(.11,1.16,.44),(.38,1.34,.27),(.77,1.39,.19)],(1.45,1.20,.75)),
        ("cavae","Venae cavae","The superior and inferior venae cavae carry venous blood from the body into the right atrium.",
         "blue",.17,[(-.68,1.64,-.21),(-.70,1.20,-.14),(-.66,.85,-.06),(-.56,.59,-.02)],(-1.56,.94,-.53)),
        ("pulmonary-veins","Pulmonary veins","Pulmonary veins deliver oxygenated blood from both lungs to the left atrium.",
         "coral",.109,[(.98,.91,-.52),(.81,.81,-.44),(.62,.70,-.30),(.48,.64,-.20)],(1.55,.38,-1.10))]
    for key,name,why,mat,radius,path,lane in vessels:
        pieces=[tube(mat,radius,path)]
        if key=="aorta":
            for i in range(3):
                x=.27+i*.119
                pieces.append(tube("red",.065,[(x,1.77+i*.032,-.19),(x-.02,2.00,-.19),(x+.015,2.14+i*.028,-.21)]))
        elif key=="pulmonary":
            pieces.append(tube(mat,.126,[(.25,1.22,.37),(.025,1.31,.08),(-.46,1.35,-.19),(-.78,1.32,-.27)]))
        elif key=="cavae":
            pieces.append(tube(mat,.15,[(-.56,.50,-.09),(-.79,.12,-.21),(-.88,-.32,-.27)]))
        elif key=="pulmonary-veins":
            for sign in (-1,1):
                for height in (.52,.82):
                    pieces.append(tube(mat,.085,[(.45,.6,-.31),(sign*.37,height,-.47),(sign*.88,height-.02,-.53)]))
        p.append(part(key,name,why,(0,0,0),lane,pieces))
    for idx,(key,name,at,inlet,leaflets) in enumerate([
        ("tricuspid","Tricuspid valve",(-.40,.26,.11),True,3),("mitral","Mitral valve",(.44,.28,-.18),True,2),
        ("pulmonic","Pulmonary valve",(-.19,.34,.25),False,3),("aortic","Aortic valve",(.18,.38,-.13),False,3)]):
        radius=.135 if not inlet else .179
        pieces=[washer("cream",radius*2+.039,.034,.81)]
        for j in range(leaflets):
            ang=2*math.pi*j/leaflets
            # Thin cusps rotate about their annular attachments.
            local=oval("light",(radius*1.15,.032,radius),(.5*radius*math.sin(ang),0,.5*radius*math.cos(ang)),rot=(0,math.degrees(ang),0))
            local["motion"]=dict(kind="heartValve",inlet=inlet,azimuth=ang)
            pieces.append(local)
        p.append(part(key,name,"Opens during ventricular filling and closes as ventricular pressure rises." if inlet else
                      "Opens during ventricular ejection and closes when arterial pressure exceeds ventricular pressure.",
                      at,((idx-1.5)*.78,.35,1.52+idx*.09),pieces))
    return dict(period=3.4,stages=["Ventricular filling","Atrial contraction","Ventricular ejection","Ventricular relaxation"],parts=p,checks=[dict(kind="valveTiming",part=k,inlet=i) for k,i in (("tricuspid",True),("mitral",True),("pulmonic",False),("aortic",False))])

BUILDERS={"espresso":espresso,"planetary":planetary,"engine":engine,"heart":heart}
def build_assembly(family):
    if family=="microscope":
        return json.loads(Path(__file__).with_name("microscope.json").read_text())
    return BUILDERS[family]()
