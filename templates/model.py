"""Editable sand3d example. Meters; Z up; -Y forward."""
import sand3d as s

# Viewer category: robot, hoofd, lijf, arm, wapen, personage or overig.
CATEGORY = 'overig'


def build(ctx):
    plate=s.extrude('Mounting plate',s.rect(.8,.5,r=.05),.06)
    s.hole(plate,.065,on=s.grid(2,1,.55,0))
    s.fillet(plate,.008,edges='top')
    s.material(plate,'painted_metal',color='#246BEB')
    return [plate]
