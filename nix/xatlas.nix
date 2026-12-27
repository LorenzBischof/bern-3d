# xatlas (https://github.com/jpcy/xatlas), the usual tool to unwrap a mesh into a texture atlas, with
# its Python bindings (https://github.com/mworchel/xatlas-python, MIT), which nixpkgs doesn't have:
# for source/sculpture_texture.py.
{ python3Packages, cmake, ninja }:
python3Packages.buildPythonPackage rec {
  pname = "xatlas";
  version = "0.0.11";
  pyproject = true;
  src = python3Packages.fetchPypi {
    inherit pname version;
    hash = "sha256-cvC8bELBklK+h+lH2d/iUcjWxpQ/1D49Fz3caxr61pM=";
  };
  build-system = [ python3Packages.scikit-build-core ];
  nativeBuildInputs = [ cmake ninja ];
  dontUseCmakeConfigure = true;
  dependencies = [ python3Packages.numpy ];
  pythonImportsCheck = [ "xatlas" ];
}
