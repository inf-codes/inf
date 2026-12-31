#ifndef INF_TRANSPORT_H
#define INF_TRANSPORT_H
#ifdef __cplusplus
extern "C" {
#endif

/* Blocking. Use a background thread. The caller must release the returned
 * UTF-8 string exactly once with inf_transport_free, including on errors. */
char *inf_transport_call(const char *request_json);
void inf_transport_free(char *response);

#ifdef __cplusplus
}
#endif
#endif
