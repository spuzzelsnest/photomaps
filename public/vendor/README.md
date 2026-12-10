# Map libraries

Served by the photo map itself, so the map does not depend on a CDN. Copied unchanged from npm;
the Leaflet files are byte for byte the ones the page used to load from unpkg.com (same SRI hashes).

| File | Package | Version | Licence |
| --- | --- | --- | --- |
| leaflet.js, leaflet.css, images/ | leaflet | 1.9.4 | BSD-2-Clause |
| leaflet.markercluster.js, MarkerCluster.css | leaflet.markercluster | 1.5.3 | MIT |
| leaflet-heat.js | leaflet.heat | 0.2.0 | BSD-2-Clause (simpleheat) |
| d3-array.min.js | d3-array | 3.2.5 | ISC |
| d3-geo.min.js | d3-geo | 3.1.2 | ISC |
| topojson-client.min.js | topojson-client | 3.1.0 | ISC |
| land-110m.json | world-atlas (Natural Earth, public domain) | 2.0.2 | ISC |

The last four draw the turning globe at the start (public/js/globe.js).
