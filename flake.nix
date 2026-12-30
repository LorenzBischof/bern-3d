{
  description = "The city of Bern in 3D, from open data, streamed to the browser";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      forAllSystems = f: nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" "aarch64-darwin" ]
        (system: f nixpkgs.legacyPackages.${system});
      nodeModules = pkgs: pkgs.importNpmLock.buildNodeModules {
        npmRoot = pkgs.lib.fileset.toSource {
          root = ./.;
          fileset = pkgs.lib.fileset.unions [ ./package.json ./package-lock.json ];
        };
        inherit (pkgs) nodejs;
      };
    in
    {
      # nix run [. -- [--all] [PORT]]: build two squares of the old town, or the whole city, and serve them
      apps = forAllSystems (pkgs: {
        default = {
          type = "app";
          meta.description = "Build Bern in 3D and serve it on localhost";
          program = pkgs.lib.getExe (pkgs.writeShellApplication {
            name = "serve-bern-3d";
            runtimeInputs = [ pkgs.nodejs pkgs.python3 ];
            runtimeEnv = {
              BERN3D_SOURCE = self;
              # three.js, esbuild and the others, from package-lock.json
              BERN3D_NODE_MODULES = "${nodeModules pkgs}/node_modules";
            };
            text = ''exec sh ${./tools/serve.sh} "$@"'';
          });
        };
      });

      devShells = forAllSystems (pkgs:
        let
          data = [ (pkgs.python3.withPackages (p: [ p.numpy p.scipy p.shapely p.embreex ])) pkgs.osmium-tool ];
          withViewer = extra: env: pkgs.mkShell ({
            packages = [ pkgs.nodejs pkgs.importNpmLock.hooks.linkNodeModulesHook ] ++ extra;
            npmDeps = nodeModules pkgs;
          } // env);
        in
        {
          data = pkgs.mkShell { packages = data; };
          # source/sculptures.py, run by hand: MeshLab and xatlas to make the photo scans light
          sculptures = pkgs.mkShell {
            packages = [ (pkgs.python3.withPackages (p: [ p.numpy p.scipy p.shapely p.pillow p.pymeshlab
              (pkgs.callPackage ./nix/xatlas.nix { python3Packages = p; }) ])) ];
          };
          viewer = withViewer [ ] { };
          default = withViewer (data ++ [ pkgs.gdal ]
            ++ pkgs.lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.chromium)
            (pkgs.lib.optionalAttrs pkgs.stdenv.hostPlatform.isLinux {
              # Mesa's software Vulkan driver, for tools/chrome.mjs without a GPU
              BERN3D_LAVAPIPE = "${pkgs.mesa}/share/vulkan/icd.d/lvp_icd.${pkgs.stdenv.hostPlatform.parsed.cpu.name}.json";
            });
        });
    };
}
