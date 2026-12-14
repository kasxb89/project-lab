"""Build a self-contained, transparent Blender transition scene."""
from pathlib import Path
import argparse
import sys
import bpy

sys.path.insert(0, str(Path(__file__).resolve().parent))
import paper
import transits
import crystal
import clock_wipe


def make(shot):
    scene = bpy.data.scenes.new("Lantern - " + shot)
    paper.S = scene
    scene.render.engine = "CYCLES"
    scene.cycles.samples = 4
    scene.render.film_transparent = True
    scene.render.resolution_x = 1920
    scene.render.resolution_y = 1080
    scene.render.resolution_percentage = 100
    scene.render.fps = 24
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    optics = bpy.data.cameras.new("Lens")
    optics.lens = 40
    optics.clip_start = 0.01
    cam = bpy.data.objects.new("Transition camera", optics)
    scene.collection.objects.link(cam)
    scene.camera = cam
    if shot == "crystal":
        crystal.build(cam)
        scene.frame_start, scene.frame_end = 170, 255
    elif shot == "clock":
        pivot = bpy.data.objects.new("Dial origin", None)
        scene.collection.objects.link(pivot)
        pivot.parent = cam
        pivot.location = (0, 0, -1.5)
        optics.lens = 28
        clock_wipe.build(pivot)
        scene.frame_start, scene.frame_end = 175, 212
    else:
        transits.make(cam, 0, 25)
        scene.frame_start, scene.frame_end = 1, 600
    for frame, name in [(79, "Flame"), (133, "Comet"), (193, "Crystal"),
                        (229, "Clock"), (337, "Doors"), (427, "Gate"), (511, "Prism")]:
        if scene.frame_start <= frame <= scene.frame_end:
            scene.timeline_markers.new(name, frame=frame)
    return scene


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--shot", choices=["transits", "clock", "crystal"], default="transits")
    parser.add_argument("--frame", type=int)
    parser.add_argument("--png", type=Path)
    opts = parser.parse_args(sys.argv[sys.argv.index("--")+1:] if "--" in sys.argv else [])
    scene = make(opts.shot)
    frame = opts.frame or {"transits": 337, "crystal": 229, "clock": 193}[opts.shot]
    if not scene.frame_start <= frame <= scene.frame_end:
        parser.error("Frame outside selected shot")
    scene.frame_set(frame)
    if bpy.context.window:
        bpy.context.window.scene = scene
    if opts.png:
        out = opts.png.resolve()
        if out.exists() or out.suffix.lower() != ".png":
            parser.error("Choose a new .png path")
        scene.render.filepath = str(out)
        bpy.ops.render.render(write_still=True, scene=scene.name)
