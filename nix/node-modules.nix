# node_modules from package-lock.json
pkgs:
pkgs.importNpmLock.buildNodeModules {
  npmRoot = pkgs.lib.fileset.toSource {
    root = ../.;
    fileset = pkgs.lib.fileset.unions [ ../package.json ../package-lock.json ];
  };
  inherit (pkgs) nodejs;
}
