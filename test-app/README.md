# DXF fork test viewer

A small web page for checking this fork of `dxf` against real drawings. It
installs the library from GitHub (`sosanuvol/dxf`, branch `develop`), not from
this folder, so it tests exactly what another app would get.

Open a `.dxf` file (or drop it on the page) and it shows:

- the drawing, rendered with the library's own `toSVG()`, with zoom and pan
- the fit points (red) and control points (blue) of every SPLINE, so you can
  see that each curve goes through its fit points
- a summary: entity and layer counts, which entity types the library does not
  draw, and any warnings the library logged
- for every spline the fork rebuilt from fit points, the largest gap between
  the drawn curve and its fit points (it should be close to zero)

"Highlight splines" colours splines orange when the file already had control
points and magenta when the fork rebuilt them from fit points.

## Run it

Needs Node 18 or newer.

```sh
cd test-app
npm install
npm run dev
```

Then open the address it prints (usually http://localhost:5173).

To pick up new commits on `develop` later:

```sh
npm run update-dxf
```

To use another branch, change the `#develop` at the end of the `dxf`
dependency in `package.json` (and in the `update-dxf` script).

## One-file version

`npm run build:single` writes `dist-single/index.html`, a single file with the
library and samples built in. It opens straight from disk, so you can send it
to someone without Node.

## Samples

The Samples menu loads drawings from `src/samples/`:

- `fit-point-stress-test.dxf`: open and closed fit-point splines from 3 to 40
  points, uneven spacing, start and end tangents, splines inside a block that
  is inserted rotated and scaled, and two ordinary control-point splines.
  Generated with ezdxf, which writes splines with fit points only.
- `spline-fit-points.dxf`: the small fixture from the unit tests.
- `splines.dxf`: ordinary splines with control points.
- `floorplan.dxf`: a larger architectural drawing without splines.
