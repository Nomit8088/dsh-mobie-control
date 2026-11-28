export interface ForbiddenImportMatch {
    readonly file: string;
    readonly line: number;
    readonly specifier: string;
    readonly reason: string;
}
export declare function isForbiddenMastraEeSpecifier(specifier: string): boolean;
export declare function scanSourceForForbiddenEeImports(source: string, fileLabel: string): ForbiddenImportMatch[];
export declare function scanPackageJsonForForbiddenEeDeps(packageJsonText: string, fileLabel: string): ForbiddenImportMatch[];
export declare function scanPackageForForbiddenEeImports(packageRootDir: string): ForbiddenImportMatch[];
