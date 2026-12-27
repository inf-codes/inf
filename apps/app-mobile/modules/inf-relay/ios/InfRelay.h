#pragma once
#include <stdbool.h>

// UTF-8 input belongs to the caller. Release the returned buffer once.
char *inf_relay_call(const char *input, bool blocking);
void inf_relay_free(char *output);
