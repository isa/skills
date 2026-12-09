const T = require('../assets/vendor.js');

// Authored meshes can batch many distinct bodies into a single draw call. Connect triangles
// at coincident positions as well as shared indices so UV seams and split normals stay joined.
function triangleIslands(geometry) {
  const positions = geometry.getAttribute('position');
  const index = geometry.getIndex();
  const count = index ? index.count : positions.count;
  const faceVertex = i => index ? index.getX(i) : i;
  const parents = Int32Array.from({length: positions.count}, (_,i) => i);
  function root(i) {
    while (parents[i] !== i) { parents[i] = parents[parents[i]]; i = parents[i]; }
    return i;
  }
  const seen = new Map();
  for (let i = 0; i < positions.count; i++) {
    const key = [positions.getX(i), positions.getY(i), positions.getZ(i)].map(v => Math.round(v * 1e7)).join(',');
    if (seen.has(key)) parents[i] = seen.get(key);
    else seen.set(key,i);
  }
  for (let i = 0; i < count; i += 3) {
    const a = root(faceVertex(i));
    parents[root(faceVertex(i+1))] = a;
    parents[root(faceVertex(i+2))] = a;
  }
  const groups = new Map();
  for (let i = 0; i < count; i += 3) {
    const id = root(faceVertex(i));
    if (!groups.has(id)) groups.set(id,[]);
    groups.get(id).push(faceVertex(i), faceVertex(i+1), faceVertex(i+2));
  }
  if (groups.size === 1) return [geometry];
  return Array.from(groups.values(), indices => {
    const coords = new Float32Array(indices.length * 3);
    indices.forEach((v,i) => {
      coords[3*i] = positions.getX(v);
      coords[3*i+1] = positions.getY(v);
      coords[3*i+2] = positions.getZ(v);
    });
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(coords,3));
    return g;
  });
}

module.exports = triangleIslands;
