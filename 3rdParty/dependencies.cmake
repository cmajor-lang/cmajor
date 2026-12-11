include(${CMAKE_CURRENT_LIST_DIR}/CPM.cmake)

CPMAddPackage(
    NAME            llvm
    GIT_REPOSITORY  https://github.com/cmajor-lang/llvm.git
    GIT_TAG         LLVM_23_2
    GIT_SHALLOW     1
    GIT_PROGRESS    TRUE
    SYSTEM          YES
)
