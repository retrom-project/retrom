package providersync

// CollectGarbage removes shared-cache chunks that no listed Provider root references
// through its completion marker. Roots without a marker keep nothing alive.
func CollectGarbage(cache string, roots []string) (int, error) {
	release, err := lock(cache)
	if err != nil {
		return 0, err
	}
	defer release()
	return collectRegisteredArtifacts(cache, roots)
}
