# The city's tiles as one derivation, for tools/shared (docs/shared-builds.md). It takes files of the checkout as they are, by
# their content: only those the build reads, so that a change to the viewer or the docs is the same build.
{ made, area ? "" }:
let
  inherit ((builtins.fromJSON (builtins.readFile ../flake.lock)).nodes.nixpkgs) locked;
  # not fetchTree, which downloads it again though the store has it
  pkgs = import (builtins.fetchTarball {
    url = "https://github.com/${locked.owner}/${locked.repo}/archive/${locked.rev}.tar.gz";
    sha256 = locked.narHash;
  }) { config = { }; overlays = [ ]; };
  inherit (pkgs.lib) fileset;
  build = fileset.toSource { root = ../build; fileset = fileset.fileFilter (f: f.hasExt "mjs") ../build; };
  # leave out tiles/made, any backup next to it (made.old, made.new) and dotfiles, without requiring tiles/made to exist
  tiles = fileset.toSource {
    root = ../tiles;
    fileset = fileset.unions (
      map (name: fileset.fileFilter (f: !(pkgs.lib.hasPrefix "." f.name)) (../tiles + "/${name}")) (
        builtins.filter (name: !(pkgs.lib.hasPrefix "." name) && builtins.match "made([._-].*)?" name == null)
          (builtins.attrNames (builtins.readDir ../tiles))
      )
    );
  };
in
pkgs.runCommandLocal "bern-city" { inherit area; nativeBuildInputs = [ pkgs.nodejs ]; } ''
  ln -s ${import ./node-modules.nix pkgs}/node_modules .
  # a copy, as node looks for the packages next to a module's real path
  cp -R ${build} build
  mkdir tiles
  ln -s ${tiles}/* tiles/
  ln -s ${builtins.storePath made} tiles/made
  # --jobs takes one digit
  node build/build.mjs tiles "$out" --no-cache --jobs=$((NIX_BUILD_CORES < 9 ? NIX_BUILD_CORES : 9)) ''${area:+--area="$area"}
''
