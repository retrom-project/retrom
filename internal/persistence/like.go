package persistence

import "strings"

var likeReplacer = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

// escapeLike escapes SQL LIKE metacharacters for ESCAPE '\' predicates.
func escapeLike(value string) string {
	return likeReplacer.Replace(value)
}
