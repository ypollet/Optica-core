# Optica core

Code shared by the Optica viewers. Each viewer is an app of its own that depends on this package; core knows none of them, the examples below take one or the other.

```
core/
├── frontend/   optica-core   Vue/TS: shadcn UI (reka-ui), assets, models, data layer
└── api/        optica_core    Flask app factory + common routes
```

## Common API

Every backend serves these routes; the frontend data layer (`src/data/providers/routes.ts`) targets the same ones.

| Route                           | Answer                                         |
| ------------------------------- | ---------------------------------------------- |
| `GET /<id>`                     | landing page (`dist/index.html`)               |
| `GET /<id>/images`              | project data, `Dataset.images()`               |
| `GET /<id>/<image>/full-image`  | image file, `Dataset.full_image()`             |
| `GET /<id>/<image>/thumbnail`   | thumbnail file, `Dataset.thumbnail()`          |
| `GET /<id>/<image>/position?x&y`| physical position, `Dataset.position()`        |

App-specific routes stay in each app and are added on the app returned by `create_app` (depthoptica adds `/<id>/<image>/profile` this way). On the frontend, `provider.imageUrl(objectPath, image, "profile")` gives the url of a route about one image for both providers (WEB: `<id>/<image>/profile`, Orthanc: `/<plugin>/<image>/profile`). The ids are encoded (`segment`), an app building its own routes on `url(route)` encodes them too.

### Backend usage

```bash
pip install -e ../core/api
```

```python
# polar/app.py
from optica_core import Dataset, acquisition, create_app, image, project


class RotationDataset(Dataset):
    manifest = "rotation.json"
    viewer = "polaroptica"   # load() refuses a manifest of another viewer or an old one

    def images(self, id):
        manifest = self.load(id)
        folder = self.thumbnails_folder(id, manifest)
        return project(*[
            acquisition(rotation["id"], size=rotation["size"], images=[
                image(entry["file"], angle=entry["angle"], hasThumbnail=self.has_thumbnail(folder, entry["file"]))
                for entry in rotation["images"]
            ])
            for rotation in manifest["acquisitions"]
        ], unit=manifest["unit"])

    def position(self, id, image_id, x, y):
        # the image's pixel size, else its acquisition's (None: not calibrated)
        pixel_size = self.pixel_size(*self.find_image(self.load(id), image_id)) or [1, 1]
        return {"x": x * pixel_size[0], "y": y * pixel_size[1]}


app = create_app(RotationDataset, logo="Polaroptica", version="1.0.0")

if __name__ == "__main__":
    app.run()
```

The manifests follow one format for every viewer, see [MANIFEST.md](MANIFEST.md).

Override `full_image` / `thumbnail` when files aren't at `<id>/<image>` and `<id>/thumbnails/<image>` (depth maps the ids of its acquisitions to their image file). An unimplemented `position` answers 404.

The data folder is `$OPTICA_DATA_FOLDER`, else `<cwd>/data`, or `create_app(..., data_folder=...)`.

Tests: `cd api && python -m venv .venv && .venv/bin/pip install -e '.[test]' && .venv/bin/pytest`

## Frontend usage

Add the package to an app:

```json
"dependencies": { "optica-core": "^0.1.0" }
```

```ts
import { Landmark, Distance, DataRepository, coreProviders, createProvider, cn } from "optica-core"
import { Button } from "optica-core/ui/button"
import "optica-core/assets/index.css"   // Tailwind v4 theme, also scans the core components
```

An app keeps only its own payload type and parsing:

```ts
import { DataRepository, coreProviders, createProvider, type ImageName, type Size } from "optica-core"

export type RotationImage = ImageName & { angle: number, image: string, thumbnail?: string }
export type ProjectData = { rotationImages: RotationImage[], size: Size }

export class RotationRepository extends DataRepository<ProjectData, RotationImage> {
    async getImages(objectPath: string) {
        const data = (await this.provider.getImages(objectPath)).data as ProjectData
        data.rotationImages = this.resolveUrls(objectPath, data.rotationImages)
        return data
    }
}

// data/setup.ts, imported first by main.ts
// the provider of the backend set in .env (VITE_BACKEND_TYPE: WEB or ORTHANC, VITE_BACKEND_URL),
// "polaroptica": the path of the app in Orthanc
const repository = new RotationRepository(createProvider(coreProviders("polaroptica")))
export function getRepository(): RotationRepository { return repository }
```

An app with its own routes passes its own providers: `createProvider({ WEB: (url) => ..., ORTHANC: (url) => ... })` (sphaer).

A landmark's `pose.image` is an `ImageRef` (`name`, `label`, `details?`), not the full image: `Landmark` and `setPose` take any image and keep only `imageRef(image)`, whose `details` are the app fields that are a string or a number (polar: `angle`, read with `angleOf(landmark)`). `Position.z` is optional so 2D (polar, spectral) and 3D (stack, depth) apps share them. App rules on them go in an `Annotations` subclass (polar's `acceptsAngle(distance, angle)`).

Type-check and tests: `cd frontend && npm install && npm run type-check && npm test`

## Projects and acquisitions

A `Project` (an object) has one or many `Acquisition`s. An acquisition holds the images taken together, in order (`images`, may be empty) and the images on their own (`standaloneImages`), plus its viewer state: `camera`, the shown image (`index` in the group or a `standalone` name) and a default `size` (an image with its own `size` overrides it).

| App       | Acquisitions        | `images`                                      | `standaloneImages`                      |
| ---       | ---                 | ---                                           | ---                                     |
| stack     | 1                   | the stack, by slice                           | the stacked results                     |
| polar     | 1                   | the rotation, by angle                        | —                                       |
| spectral  | one per view        | images ordered by the wavelength of the light | specific images (like "White" or "VIL") |
| sphaer    | 1                   | the sphere of views                           | —                                       |
| depth     | one per depth image | —                                             | the depth image, with its `size`        |

```ts
const project = await repository.getImages(objectPath)   // ProjectRepository
project.acquisition?.setIndex(3)                          // image of the group
project.acquisition?.select("result.png")                 // by name, group or standalone
project.selectedImage                                     // what the ImageViewer shows
project.acquisition?.sizeOf()                             // its size
```

App images extend `ProjectImage` (`RotationImage = ProjectImage & { angle: number }`) and get `Acquisition<RotationImage>`; extend the class for app getters (spectral's wavelength gradient, polar's angle map).

The backend returns the standard payload with the helpers of `optica_core`:

```python
from optica_core import acquisition, image, project

def images(self, id):
    manifest = self.load(id)
    # the thumbnail is only given to the images whose thumbnail file exists
    folder = self.thumbnails_folder(id, manifest)
    stack = manifest["acquisitions"][0]

    return project(acquisition(
        stack["id"], size=stack["size"],
        images=[image(entry["file"], hasThumbnail=self.has_thumbnail(folder, entry["file"])) for entry in stack["images"]],
        standalone_images=[image(entry["file"], entry["label"], hasThumbnail=self.has_thumbnail(folder, entry["file"]))
                           for entry in stack.get("standaloneImages", [])],
    ), unit=manifest["unit"])
```

`ProjectRepository` reads it as is; the Flask backends and the Orthanc plugin both send it. A backend with another payload can still pass a parser: `new ProjectRepository(provider, (data) => [{ id: "rotation", images: data.rotationImages, size: data.size }])` (see `frontend/tests/project.test.ts`).

### Annotations

Each acquisition owns its `annotations`: all its images, grouped and standalone, share one coordinate space, so one set of landmarks and distances and one calibration (`adjustFactor`, `scale`, a `ScaleUnit` such as `"mm"`). They also keep the sidebar state (`tab`, `selectedDistanceIndex`).

```ts
const annotations = project.acquisition!.annotations     // through the store: reactive
annotations.landmarks.push(landmark)
const distance = annotations.selectedDistance ?? annotations.newDistance()   // the stored, reactive one
annotations.removeLandmark(id); annotations.showInSidebar(landmark)

project.annotationsToJSON()          // { [acquisition id]: { scale_factor, scale, landmarks, distances } }
project.importAnnotations(object)    // that, or a single set (old exports) for the selected acquisition
project.annotationsToCSVRows()       // header + one row per landmark, with its acquisition
usePersistedAnnotations(() => store.project)   // in a component: kept in sessionStorage across reloads
```

The sidebar state is saved across reloads (`getSelection`/`setSelection`) but not exported. An app with more annotations or rules extends `Annotations` and its `Acquisition` returns it from `createAnnotations()` with `declare annotations: …` (polar: `PolarAnnotations`, depth: `DepthAnnotations` with its profiles).

An app whose landmarks are not the core ones implements `AnnotationsSet` (`toJSON`, `merge`, `restore`, `getSelection`/`setSelection`, `csvHeader`, `toCSVRows`) and passes it as the second type of `Acquisition`: `Project` export/import/CSV and `usePersistedAnnotations` only go through that interface (sphaer: `SphaerAcquisition extends Acquisition<SphereImage, SphaerAnnotations>`, landmarks posed on several views).

Watch the annotations, not the whole project: a deep watcher on the project walks through all its images.

## Viewers

`ImageViewer` (canvas: pan, wheel zoom, thumbnail → full image, landmarks and distances) and `ThumbnailViewer` (image + red box of the visible area) don't know any store: the app passes the data and reacts to events.

```vue
<script setup lang="ts">
import { ImageViewer } from "optica-core/ui/image-viewer"
import { ThumbnailViewer } from "optica-core/ui/thumbnail-viewer"
</script>

<ImageViewer :image="selectedImage" :size="size" :camera="camera"
  :landmarks="landmarks" :distances="distances"
  @place="addLandmark" @remove="deleteLandmark" @move="moveLandmark" @select="showInSidebar" />

<ThumbnailViewer :src="selectedImage.thumbnail || selectedImage.image" :size="size" :zoom-rect="camera.zoomRect" />
```

`camera` (`{ zoom, offset, zoomRect }`, `createCamera()`) is a reactive object owned by the app, the viewer updates it in place; `zoom <= 0` means fit to screen. `image` is a `ProjectImage` (`name`, `image`, `thumbnail?`), all coordinates are in pixels of the full image (`size`).

| Prop / event | Use |
| --- | --- |
| `@place(pos)` / `@remove(landmark)` | right click on the image / on a landmark |
| `@select(landmark)` / `@move(landmark, pos)` | left click on a landmark / end of its drag (pos clamped to the image) |
| `editable=false` | pan and zoom only |
| `contextMenu` + `@contextmenu(pos, landmark)` | right click opens a wrapping `ContextMenuTrigger` instead of place/remove |
| `markerPosition(landmark)` | where a landmark is on the shown image (default `pose.marker`) |
| `markerStroke(landmark)` | dot outline (default black on its own image, white elsewhere) |
| `canDrag(landmark)` | forbid moving some landmarks on this image |
| `extraLandmarks` + `draw(ctx, view)` | landmarks drawn by the app (`view.toCanvas`, `view.markerOf`, `view.drawLandmark`) |
| `fitOnImageChange` | refit on every image change |
| `ThumbnailViewer @drag(movement)` | drag on the thumbnail, as a fraction of its size |

How each app maps on it:

- **spectral**: .
- **stack**: as above, `:editable="imagesStore.image == 'stack'"`.
- **polar**: `:can-drag="(l) => annotations.canMoveTo(l, angle)"`, `@select` switches the sidebar tab.
- **depth** (see `depth-core/src/components/DepthViewer.vue`): profiles' ends go in `extraLandmarks` and are drawn with `draw` (line, triangle end, ticks, hover position); `@move` recomputes the profile when the landmark belongs to one; the profiles are watched to call the exposed `update()` (the hover of the chart is not a landmark change).
- **sphaer**: wrap in `ContextMenu`/`ContextMenuTrigger` with `context-menu fit-on-image-change`, `:marker-position="(l) => l.getPoses().get(image.name) ?? image.reprojections.get(l.id)"`, `:marker-stroke="(l) => l.getPoses().has(image.name) ? 'black' : 'white'"`. Its CameraViewer becomes `<ImageOverview @drag="(m) => { acquisition.moveLongitude(m.x * 180); acquisition.moveLatitude(m.y * 180) }" />` (`ImageOverview` forwards the `drag` of its thumbnail).

## Sidebar and menu components

Same rule as the viewers: no store inside, the app binds its state with `v-model` and slots.

```vue
<AnnotationTabs v-model="landmarksStore.tab">            <!-- :tabs adds e.g. { value: 'profiles' } -->
  <template #landmarks>
    <LandmarkList v-model="landmarksStore.landmarks">
      <template #info="{ landmark }">{{ landmark.pose.image.label }}</template>
    </LandmarkList>
  </template>
  <template #distances>
    <DistanceList v-model="landmarksStore.distances" v-model:selected="landmarksStore.selectedDistanceIndex"
      v-model:scale="landmarksStore.scale" :adjust-factor="landmarksStore.adjustFactor" />
  </template>
</AnnotationTabs>

<AppMenu v-model:reverse="settingsStore.isLeft" app-name="Polaroptica" @import="importJSON" @export="exportAnnotations">
  <template #help-guide><HelpGuide /></template>
</AppMenu>

<ProjectLoader :load="getImages" v-slot="{ data }"> <ImageViewer ... /> </ProjectLoader>
```

| Component | Replaces | Variable parts |
| --- | --- | --- |
| `LandmarkList` / `LandmarkIteration` | `landmark/*` | `#info` (angle, image label, 3D pose), `#actions` (sphaer reset), `color-picker`, `visibility-toggle`, `highlighted`, `@activate` (row double click), `@remove` |
| `DistanceList` / `DistanceIteration` | `distance/DistanceList`, `DistanceIteration` | `#info` (polar angle), `#landmark-info` |
| `SelectScale` | `select-scale` | `v-model` unit |
| `ToggleImage` | image toggle of the depth and stack `Sidebar` | `v-model` value of the shown image, `items` (`{ value, label }[]`); clicking the active button keeps it |
| `AnnotationTabs` | tab block of every `Sidebar` | `tabs`, one slot per tab |
| `AppMenu` | `Menu.vue` | `@import(text)`, `@export('csv' \| 'json')`, `#help-guide`, `#menus`, `credits` (content of Help › Credits, `{ developers, projects, institutions }`, kept by each viewer in `src/config/credits.ts`; no item without it; the shared logos are in `optica-core/assets/images/credits/`), `importable`/`exportable` (spectral: false) |
| `ProjectLoader` | `CameraViewer` loaders | `load`, called once when mounted (remount it with `:key` to load another object) |

`units` (on `SelectScale`, `DistanceList`, `DistanceIteration`) restricts the units offered, depth leaves out `px`.

`distance.length(scale)` returns a length in image units: the core `Distance` sums its segments, physical (`distance`) or in pixels (`distancePx`) for the `px` scale. `Annotations.scaled(distance)` gives it in the scale of the annotations, corrected by `adjustFactor` and rounded; the lists show it through their `annotations` prop. `Annotations.calibrate(distance, target)` sets `adjustFactor` from a known length. The calibration is for physical lengths: it is not applied, nor set, in `px`.

Export helpers (`lib/export.ts`): `downloadCSV`, `downloadJSON`, `exportFilename("polar", objectPath, "json")`, with the `Project` annotation methods above. They replace `file-saver`.

Kept per app: the logos (each app has its own artwork), the sidebar layouts around `AnnotationTabs` (slider, circular slider, toggle group), the stores and views. The `navbar` is an unused TailwindUI template and was left out.

## What is in the core

- **Viewers**: `image-viewer` (+ `drawing.ts` helpers: `drawDot`, `drawTarget`, `pointInsideCircle`), `thumbnail-viewer`.
- **Annotation UI**: `landmark`, `distance` (list, iteration), `select-scale`, `annotation-tabs`, `app-menu`, `project-loader`.
- **UI** (`frontend/src/components/ui`): button, card, command, context-menu, credits, dialog, form*, input, input-group, label, menubar, scroll-area, select, separator, sheet, slider, switch, tabs, textarea, toggle, toggle-group — taken from polar (fully on reka-ui + Tailwind v4), card/credits from depth, form from sphaer. *optional peer dep (`vee-validate`).
- **Assets**: `base.css`, `main.css`, `index.css` (theme), DejaVuSans font, target/dot icons, partner logos.
- **Lib**: `cn`, angle conversions, `computeDistance`, `Scale`, viewer constants, `interaction` (ids of the landmark pressed in a list and of the one dragged in the viewer: UI state, kept out of the models).
- **Models**: `Project`, `Acquisition`, `Annotations`, `Coordinates`, `Position`, `ImageName`, `ProjectImage`, `Size`, `Camera`, `Landmark`, `Distance`, `DequeMax2`.
- **Data layer**: `DataProvider`, `WebProvider`, `OrthancProvider`, `DataRepository`, `ProjectRepository`, `createProvider` / `coreProviders` (the provider of the backend set in `.env`).

